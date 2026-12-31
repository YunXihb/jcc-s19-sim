//! Replay a collection of labelled observations. Each match gets one vote in
//! the outcome score regardless of the Monte Carlo budget for that match.
use super::{Case, HealthCheck, UnitError};
use crate::{report::Outcome, Ruleset};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CaseSet {
    pub cases: Vec<NamedCase>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NamedCase {
    pub name: String,
    pub payload: Case,
}

#[derive(Debug, Serialize)]
pub struct SetReport {
    pub total_runs: u64,
    pub mean_brier: f64,
    pub comparison: Comparison,
    pub duration_mae_ms: Metric,
    pub first_cast_mae_ms: Metric,
    pub damage_mae: Metric,
    #[serde(skip_serializing_if = "Metric::missing")]
    pub health_mae_pp: Metric,
    /// Equal weight per match so long fights do not dominate the trace score.
    #[serde(skip_serializing_if = "Metric::missing")]
    pub health_match_mae_pp: Metric,
    pub first_attack_target_probability: Metric,
    pub results: Vec<CaseResult>,
}

/// All references use the same four-class score as the battle model. The
/// binary 50:50 baseline assigns zero probability to simultaneous KO or timeouts.
#[derive(Debug, Serialize)]
pub struct Comparison {
    pub matches: usize,
    pub majority_correct: usize,
    pub no_majority: usize,
    pub scheduled_matches: usize,
    pub always_board_brier: f64,
    pub always_opponent_brier: f64,
    pub even_brier: f64,
}

#[derive(Debug, Serialize)]
pub struct CaseResult {
    pub name: String,
    pub profile: Ruleset,
    pub first_seed: u32,
    pub runs: u32,
    pub outcome: Outcome,
    pub majority: Option<Outcome>,
    pub board_win_rate: f64,
    pub observed_outcome_probability: f64,
    pub brier: f64,
    pub duration_error_ms: Option<f64>,
    pub units: Vec<UnitError>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub health: Vec<HealthCheck>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Metric {
    /// Number of observations with a defined prediction. This can be zero.
    pub count: usize,
    pub mean: Option<f64>,
}
impl Metric {
    fn missing(&self) -> bool {
        self.count == 0
    }
}

fn mean(values: impl Iterator<Item = f64>) -> Metric {
    let (count, sum) = values.fold((0, 0.), |(n, sum), x| (n + 1, sum + x));
    Metric {
        count,
        mean: (count != 0).then(|| sum / count as f64),
    }
}

impl NamedCase {
    fn evaluate(&self) -> Result<CaseResult, String> {
        if self.name.trim().is_empty() {
            return Err("记录名称不能为空".into());
        }
        let case = &self.payload;
        let plan = case.request.prepare()?;
        let score = plan.evaluate(case.runs, &case.actual)?;
        let majority = score
            .prediction
            .totals
            .counts()
            .iter()
            .position(|&n| n > case.runs / 2)
            .map(|i| score.prediction.outcome_order[i]);
        Ok(CaseResult {
            name: self.name.clone(),
            profile: case.request.profile,
            first_seed: case.request.seed,
            runs: case.runs,
            outcome: case.actual.outcome,
            majority,
            board_win_rate: score.prediction.board_win_rate,
            observed_outcome_probability: score.observed_outcome_probability,
            brier: score.brier,
            duration_error_ms: score.duration_error_ms,
            units: score.units,
            health: score.health,
        })
    }
}

impl CaseSet {
    pub fn total_runs(&self) -> u64 {
        self.cases.iter().map(|c| u64::from(c.payload.runs)).sum()
    }

    pub fn evaluate(&self) -> Result<SetReport, String> {
        if self.cases.is_empty() {
            return Err("至少需要一条实战记录".into());
        }
        let results: Vec<_> = self
            .cases
            .iter()
            .enumerate()
            .map(|(i, case)| {
                case.evaluate()
                    .map_err(|e| format!("第 {} 条记录「{}」校验失败，{e}", i + 1, case.name))
            })
            .collect::<Result<_, _>>()?;
        let units = || results.iter().flat_map(|r| &r.units);
        let duration = results.iter().filter_map(|r| r.duration_error_ms);
        let n = results.len();
        let board = results
            .iter()
            .filter(|r| r.outcome == Outcome::Board)
            .count();
        let opponent = results
            .iter()
            .filter(|r| r.outcome == Outcome::Opponent)
            .count();
        let comparison = Comparison {
            matches: n,
            majority_correct: results
                .iter()
                .filter(|r| r.majority == Some(r.outcome))
                .count(),
            no_majority: results.iter().filter(|r| r.majority.is_none()).count(),
            scheduled_matches: self
                .cases
                .iter()
                .filter(|case| {
                    let r = &case.payload.request;
                    r.board
                        .iter()
                        .chain(&r.opponent)
                        .any(|m| !m.timed_items.is_empty())
                })
                .count(),
            always_board_brier: 2.0 * (n - board) as f64 / n as f64,
            always_opponent_brier: 2.0 * (n - opponent) as f64 / n as f64,
            even_brier: 0.5 + (n - board - opponent) as f64 / n as f64,
        };
        Ok(SetReport {
            total_runs: self.total_runs(),
            comparison,
            mean_brier: results.iter().map(|r| r.brier).sum::<f64>() / results.len() as f64,
            duration_mae_ms: mean(duration.map(f64::abs)),
            first_cast_mae_ms: mean(units().filter_map(|u| u.first_cast_error_ms).map(f64::abs)),
            damage_mae: mean(units().filter_map(|u| u.damage_error).map(f64::abs)),
            health_mae_pp: mean(
                results
                    .iter()
                    .flat_map(|r| &r.health)
                    .map(|p| p.error_pp.abs()),
            ),
            health_match_mae_pp: mean(
                results
                    .iter()
                    .filter_map(|r| mean(r.health.iter().map(|p| p.error_pp.abs())).mean),
            ),
            first_attack_target_probability: mean(
                units().filter_map(|u| u.first_attack_target_probability),
            ),
            results,
        })
    }
}
