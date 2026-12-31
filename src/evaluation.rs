//! Compare an independent observation with a pre-combat formation.
//! No field in Actual is ever passed to the battle engine.
mod health;
pub use health::{HealthCheck, HealthReading};
mod set;
pub use set::{CaseResult, CaseSet, Comparison, Metric, NamedCase, SetReport};

use crate::{batch::Batch, report::Outcome, Prepared, Request};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Case {
    pub request: Request,
    pub runs: u32,
    pub actual: Actual,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Actual {
    pub outcome: Outcome,
    pub duration_ms: Option<u32>,
    #[serde(default)]
    pub units: Vec<ObservedUnit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub health: Vec<HealthReading>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ObservedUnit {
    /// Stable opening actor number, including side. This distinguishes duplicate champions.
    pub actor: usize,
    pub first_attack_target: Option<usize>,
    pub first_cast_ms: Option<u32>,
    /// Effective damage, including shields. Unknown observations are not zeroes.
    pub damage: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct Assessment<'a> {
    pub prediction: Batch<'a>,
    pub actual: Actual,
    pub observed_outcome_probability: f64,
    /// Four-class Brier score (sum of squared errors), range [0, 2].
    pub brier: f64,
    /// Predicted mean minus measured value. Positive means an overestimate.
    pub duration_error_ms: Option<f64>,
    pub units: Vec<UnitError>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub health: Vec<HealthCheck>,
}

#[derive(Debug, Serialize)]
pub struct UnitError {
    pub actor: usize,
    pub first_attack_target_probability: Option<f64>,
    pub first_cast_error_ms: Option<f64>,
    pub damage_error: Option<f64>,
}

impl Prepared {
    pub fn evaluate(&self, runs: u32, actual: &Actual) -> Result<Assessment<'_>, String> {
        let split = self.request.board.len();
        let n = split + self.request.opponent.len();
        if actual.duration_ms == Some(0) {
            return Err("实战时长须为正数，未知请留空".into());
        }
        let mut seen = BTreeSet::new();
        for unit in &actual.units {
            if unit.actor >= n || !seen.insert(unit.actor) {
                return Err(format!("实战棋子编号 {} 越界或重复", unit.actor));
            }
            if unit.first_attack_target.is_none()
                && unit.first_cast_ms.is_none()
                && unit.damage.is_none()
            {
                return Err("每条棋子记录至少填写一项实测值".into());
            }
            if let Some(j) = unit.first_attack_target {
                if j >= n || (j < split) == (unit.actor < split) {
                    return Err("首攻目标必须是另一方的开局棋子".into());
                }
            }
            if let (Some(t), Some(end)) = (unit.first_cast_ms, actual.duration_ms) {
                if t > end {
                    return Err("首次施法不能晚于实战结束".into());
                }
            }
        }
        let (prediction, health) = self.sample_health(runs, actual, n)?;
        let probability = |count: u32| f64::from(count) / f64::from(runs);
        let counts = prediction.totals.counts();
        let truth = actual.outcome.index();
        let brier = counts
            .iter()
            .enumerate()
            .map(|(i, &count)| (probability(count) - if i == truth { 1.0 } else { 0.0 }).powi(2))
            .sum();
        let units = actual
            .units
            .iter()
            .map(|u| {
                let a = &prediction.totals.actors[u.actor];
                UnitError {
                    actor: u.actor,
                    first_attack_target_probability: u.first_attack_target.map(|target| {
                        probability(*a.first_attack_targets.get(&target).unwrap_or(&0))
                    }),
                    first_cast_error_ms: a
                        .mean_first_cast_ms()
                        .zip(u.first_cast_ms)
                        .map(|(mean, measured)| mean - f64::from(measured)),
                    damage_error: u
                        .damage
                        .map(|v| prediction.mean_damage_by_actor[u.actor] - f64::from(v)),
                }
            })
            .collect();
        Ok(Assessment {
            observed_outcome_probability: probability(counts[truth]),
            brier,
            duration_error_ms: actual
                .duration_ms
                .map(|t| prediction.mean_duration_ms - f64::from(t)),
            actual: actual.clone(),
            prediction,
            units,
            health,
        })
    }
}
