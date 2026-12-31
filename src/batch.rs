//! Fixed-seed batch analysis. No per-tick memory is allocated on this path.
use crate::{
    input::Prepared,
    report::{outcome, Opening, Outcome, STEP_MS},
};
use s19sim::combat::ResultData;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Default, Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ActorTotals {
    pub survived: u32,
    pub cast_runs: u32,
    pub sum_first_cast_ms: u64,
    /// Keys are initial actor IDs. Summons, which may differ between runs, get a separate count.
    pub first_attack_targets: BTreeMap<usize, u32>,
    pub first_attack_summon: u32,
}
impl ActorTotals {
    pub fn mean_first_cast_ms(&self) -> Option<f64> {
        (self.cast_runs > 0).then(|| self.sum_first_cast_ms as f64 / f64::from(self.cast_runs))
    }
}

#[derive(Default, Debug, Clone, Serialize, PartialEq)]
pub struct Totals {
    pub board_wins: u32,
    pub opponent_wins: u32,
    pub double_ko: u32,
    pub timeout: u32,
    pub duration_ms: u64,
    /// Sums refer to the original deployed actor IDs. Summons are counted separately.
    pub damage_by_actor: Vec<u64>,
    pub hp_damage_by_actor: Vec<u64>,
    pub summon_damage: [u64; 2],
    pub actors: Vec<ActorTotals>,
    pub first_seed_by_outcome: [Option<u32>; 4],
}
impl Totals {
    fn add(&mut self, run: &ResultData, seed: u32) -> Outcome {
        let result = outcome(run);
        self.first_seed_by_outcome[result.index()].get_or_insert(seed);
        match result {
            Outcome::Board => self.board_wins += 1,
            Outcome::Opponent => self.opponent_wins += 1,
            Outcome::DoubleKo => self.double_ko += 1,
            Outcome::Timeout => self.timeout += 1,
        }
        self.duration_ms += (run.ticks * STEP_MS) as u64;
        let n = run.first_actions.len();
        self.damage_by_actor.resize(n, 0);
        self.hp_damage_by_actor.resize(n, 0);
        self.actors.resize_with(n, ActorTotals::default);
        for (i, first) in run.first_actions.iter().enumerate() {
            let actor = &mut self.actors[i];
            actor.survived += u32::from(run.summary[i].0 > 0);
            if let Some(tick) = first.cast_tick {
                actor.cast_runs += 1;
                actor.sum_first_cast_ms += (tick * STEP_MS) as u64;
            }
            if let Some(target) = first.attack_target {
                if target < n {
                    *actor.first_attack_targets.entry(target).or_default() += 1;
                } else {
                    actor.first_attack_summon += 1;
                }
            }
            let hp = run.summary[i].1 as u64;
            self.hp_damage_by_actor[i] += hp;
            self.damage_by_actor[i] += hp + run.shield_damage[i] as u64;
        }
        for s in &run.summons {
            self.summon_damage[s.side] +=
                run.summary[s.index].1 as u64 + run.shield_damage[s.index] as u64;
        }
        result
    }
    pub fn counts(&self) -> [u32; 4] {
        [
            self.board_wins,
            self.opponent_wins,
            self.double_ko,
            self.timeout,
        ]
    }
}
#[derive(Debug, Serialize)]
pub struct Batch<'a> {
    pub opening: Opening<'a>,
    pub first_seed: u32,
    pub runs: u32,
    pub outcome_order: [Outcome; 4],
    pub totals: Totals,
    pub board_win_rate: f64,
    pub mean_duration_ms: f64,
    pub mean_damage_by_actor: Vec<f64>,
    pub mean_first_cast_ms_by_actor: Vec<Option<f64>>,
}
#[derive(Debug, Serialize)]
pub struct Comparison<'a> {
    pub before: Batch<'a>,
    pub after: Batch<'a>,
    pub board_win_rate_delta: f64,
    /// Rows are "before", columns are "after". Entries follow outcome_order.
    pub outcome_order: [Outcome; 4],
    pub transitions: [[u32; 4]; 4],
    pub first_seed_by_transition: [[Option<u32>; 4]; 4],
    pub first_outcome_change_seed: Option<u32>,
}
const ORDER: [Outcome; 4] = [
    Outcome::Board,
    Outcome::Opponent,
    Outcome::DoubleKo,
    Outcome::Timeout,
];
impl Outcome {
    pub(crate) fn index(self) -> usize {
        ORDER.iter().position(|&v| v == self).unwrap()
    }
}

fn seeds(start: u32, count: u32) -> Result<std::ops::RangeInclusive<u32>, String> {
    if count == 0 {
        return Err("局数必须为正整数".into());
    }
    Ok(start
        ..=start
            .checked_add(count - 1)
            .ok_or("种子末值超过 u32 范围")?)
}
impl Prepared {
    fn batch_result(&self, count: u32, totals: Totals) -> Batch<'_> {
        let avg = |n: u64| n as f64 / f64::from(count);
        Batch {
            opening: self.opening(),
            first_seed: self.request.seed,
            runs: count,
            outcome_order: ORDER,
            board_win_rate: avg(totals.board_wins.into()),
            mean_duration_ms: avg(totals.duration_ms),
            mean_damage_by_actor: totals.damage_by_actor.iter().copied().map(avg).collect(),
            mean_first_cast_ms_by_actor: totals
                .actors
                .iter()
                .map(ActorTotals::mean_first_cast_ms)
                .collect(),
            totals,
        }
    }
    fn accumulate(&self, seed: u32, t: &mut Totals) -> Outcome {
        t.add(&self.fast(seed), seed)
    }
    pub fn sample(&self, count: u32) -> Result<Batch<'_>, String> {
        let mut totals = Totals::default();
        for seed in seeds(self.request.seed, count)? {
            self.accumulate(seed, &mut totals);
        }
        Ok(self.batch_result(count, totals))
    }
    /// Stream one recorded round at a time only when the observer requested
    /// health checkpoints. The independent batch uses the same seed schedule.
    pub(crate) fn sample_frames(
        &self,
        count: u32,
        mut inspect: impl FnMut(&ResultData, &[Vec<i32>]) -> Result<(), String>,
    ) -> Result<Batch<'_>, String> {
        use s19sim::rng::Random;
        let mut totals = Totals::default();
        for seed in seeds(self.request.seed, count)? {
            let (run, ledger) = self.with_inputs(seed, |inputs| {
                self.battle().review(
                    &mut Random::seed(&[seed]),
                    crate::input::MODEL,
                    inputs,
                    true,
                )
            });
            inspect(&run, ledger.maxima.as_deref().ok_or("缺少生命上限记录")?)?;
            totals.add(&run, seed);
        }
        Ok(self.batch_result(count, totals))
    }
    pub fn compare<'a>(
        &'a self,
        after: &'a Prepared,
        count: u32,
    ) -> Result<Comparison<'a>, String> {
        if self.request.seed != after.request.seed {
            return Err("配对对照要求相同的起始种子，可用 --seed 统一指定".into());
        }
        let (mut a, mut b) = (Totals::default(), Totals::default());
        let mut transitions = [[0; 4]; 4];
        let mut first_seed_by_transition = [[None; 4]; 4];
        let mut first_outcome_change_seed = None;
        for seed in seeds(self.request.seed, count)? {
            let (before, after) = (
                self.accumulate(seed, &mut a),
                after.accumulate(seed, &mut b),
            );
            transitions[before.index()][after.index()] += 1;
            first_seed_by_transition[before.index()][after.index()].get_or_insert(seed);
            if before != after {
                first_outcome_change_seed.get_or_insert(seed);
            }
        }
        let before = self.batch_result(count, a);
        let after = after.batch_result(count, b);
        Ok(Comparison {
            board_win_rate_delta: after.board_win_rate - before.board_win_rate,
            before,
            after,
            outcome_order: ORDER,
            transitions,
            first_seed_by_transition,
            first_outcome_change_seed,
        })
    }
}
