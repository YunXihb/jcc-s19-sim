//! Fixed-seed batch analysis. No per-tick memory is allocated on this path.
use crate::{
    input::Prepared,
    report::{outcome, Opening, Outcome, STEP_MS},
};
use s19sim::combat::ResultData;
use serde::Serialize;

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
}
impl Totals {
    fn add(&mut self, run: &ResultData, n: usize) -> Outcome {
        let result = outcome(run);
        match result {
            Outcome::Board => self.board_wins += 1,
            Outcome::Opponent => self.opponent_wins += 1,
            Outcome::DoubleKo => self.double_ko += 1,
            Outcome::Timeout => self.timeout += 1,
        }
        self.duration_ms += (run.ticks * STEP_MS) as u64;
        self.damage_by_actor.resize(n, 0);
        self.hp_damage_by_actor.resize(n, 0);
        for i in 0..n {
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
}
#[derive(Debug, Serialize)]
pub struct Batch<'a> {
    pub opening: Opening<'a>,
    pub first_seed: u32,
    pub runs: u32,
    pub totals: Totals,
    pub board_win_rate: f64,
    pub mean_duration_ms: f64,
    pub mean_damage_by_actor: Vec<f64>,
}
#[derive(Debug, Serialize)]
pub struct Comparison<'a> {
    pub before: Batch<'a>,
    pub after: Batch<'a>,
    pub board_win_rate_delta: f64,
    /// Rows are "before", columns are "after". Entries follow outcome_order.
    pub outcome_order: [Outcome; 4],
    pub transitions: [[u32; 4]; 4],
    pub first_outcome_change_seed: Option<u32>,
}
const ORDER: [Outcome; 4] = [
    Outcome::Board,
    Outcome::Opponent,
    Outcome::DoubleKo,
    Outcome::Timeout,
];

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
            board_win_rate: avg(totals.board_wins.into()),
            mean_duration_ms: avg(totals.duration_ms),
            mean_damage_by_actor: totals.damage_by_actor.iter().copied().map(avg).collect(),
            totals,
        }
    }
    fn accumulate(&self, seed: u32, t: &mut Totals) -> Outcome {
        t.add(
            &self.fast(seed),
            self.teams[0].pieces.len() + self.teams[1].pieces.len(),
        )
    }
    pub fn sample(&self, count: u32) -> Result<Batch<'_>, String> {
        let mut totals = Totals::default();
        for seed in seeds(self.request.seed, count)? {
            self.accumulate(seed, &mut totals);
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
        let mut first_outcome_change_seed = None;
        for seed in seeds(self.request.seed, count)? {
            let (before, after) = (
                self.accumulate(seed, &mut a),
                after.accumulate(seed, &mut b),
            );
            let ix = |o| ORDER.iter().position(|&v| v == o).unwrap();
            transitions[ix(before)][ix(after)] += 1;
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
            first_outcome_change_seed,
        })
    }
}
