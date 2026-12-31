//! Move or swap allied units, preserving identities, gear, conditions and opponents.
//! Selection only sees training seeds. The separate evaluation block is never
//! consulted when deciding which candidates to return or how to order them.
use crate::{
    board::{Tile, COLUMNS, HALF},
    report::{outcome, Outcome, STEP_MS},
    Prepared, Request,
};
use s19sim::combat::Gear;
use serde::{Deserialize, Serialize};
use std::{cmp::Reverse, collections::BTreeSet};

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Effort {
    Quick,
    #[default]
    Balanced,
    Deep,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub effort: Effort,
    /// Opening actor IDs, including the side. Only own actors may be locked.
    pub locked: Vec<usize>,
    /// Keep each unit in its initial front (A/B) or back (C/D) half.
    pub keep_rows: bool,
    /// Secondary goal after wins and avoiding losses.
    pub protect: Option<usize>,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Budget {
    pub screen_runs: u32,
    pub shortlist_runs: u32,
    pub validation_runs: u32,
    pub beam: usize,
    pub shortlist: usize,
}

impl Effort {
    pub fn budget(self) -> Budget {
        let (screen_runs, shortlist_runs, validation_runs, beam, shortlist) = match self {
            Self::Quick => (4, 16, 48, 0, 8),
            Self::Balanced => (8, 48, 128, 2, 14),
            Self::Deep => (16, 96, 256, 4, 24),
        };
        Budget {
            screen_runs,
            shortlist_runs,
            validation_runs,
            beam,
            shortlist,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Stats {
    pub wins: u32,
    pub losses: u32,
    pub double_ko: u32,
    pub timeout: u32,
    pub win_rate: f64,
    pub mean_duration_ms: f64,
    pub mean_survivors: f64,
    pub protected_survival: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Change {
    pub actor: usize,
    pub name: &'static str,
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Proposal {
    pub changes: Vec<Change>,
    pub request: Request,
    pub training: Stats,
    pub validation: Stats,
    pub gained: u32,
    pub lost: u32,
    pub win_rate_delta: f64,
    /// Two-sided exact paired sign test over win ↔ non-win transitions.
    pub paired_p: f64,
    pub first_gain_seed: Option<u32>,
    pub first_loss_seed: Option<u32>,
}

fn paired_p(gained: u32, lost: u32) -> f64 {
    // At most 256 validation pairs, so 2^-n stays representable.
    let n = gained + lost;
    let mut mass = 2_f64.powi(-(n as i32));
    let mut tail = mass;
    for i in 1..=gained.min(lost) {
        mass *= f64::from(n - i + 1) / f64::from(i);
        tail += mass;
    }
    (tail * 2.).min(1.)
}

#[derive(Debug, Serialize)]
pub struct Recommendations {
    pub request: Request,
    pub settings: Settings,
    pub budget: Budget,
    pub validation_seed: u32,
    pub unique_candidates: usize,
    pub rejected: usize,
    pub simulated: u64,
    pub baseline_training: Stats,
    pub baseline_validation: Stats,
    /// Index zero only if the preselected winner improved on both blocks.
    pub recommended: Option<usize>,
    pub proposals: Vec<Proposal>,
}

#[derive(Debug, Default)]
struct Trial {
    results: Vec<Outcome>,
    wins: u32,
    losses: u32,
    double_ko: u32,
    survived: u32,
    allied_alive: u32,
    duration: i64,
    // Remaining HP on either side separates candidates with identical results.
    remaining: i64,
    pace: i64,
}

impl Trial {
    fn run(plan: &Prepared, start: u32, count: u32, protect: Option<usize>) -> Self {
        let mut result = Self::default();
        let own = plan.request.board.len();
        let total = own + plan.request.opponent.len();
        for offset in 0..count {
            let battle = plan.fast(start + offset);
            let end = outcome(&battle);
            let ticks = i64::from(battle.ticks);
            result.duration += ticks;
            result.results.push(end);
            match end {
                Outcome::Board => {
                    result.wins += 1;
                    result.pace -= ticks
                }
                Outcome::Opponent => {
                    result.losses += 1;
                    result.pace += ticks
                }
                Outcome::DoubleKo => result.double_ko += 1,
                Outcome::Timeout => (),
            }
            if let Some(actor) = protect {
                result.survived += u32::from(battle.summary[actor].0 > 0);
            }
            for (actor, &(hp, _)) in battle.summary.iter().take(total).enumerate() {
                let hp = i64::from(hp.max(0));
                if actor < own {
                    result.remaining += hp;
                    result.allied_alive += u32::from(hp > 0);
                } else {
                    result.remaining -= hp;
                }
            }
        }
        result
    }
    fn stats(&self, protect: Option<usize>) -> Stats {
        let count = self.results.len() as u32;
        let n = f64::from(count);
        Stats {
            wins: self.wins,
            losses: self.losses,
            double_ko: self.double_ko,
            timeout: count - self.wins - self.losses - self.double_ko,
            win_rate: f64::from(self.wins) / n,
            mean_duration_ms: self.duration as f64 * f64::from(STEP_MS) / n,
            mean_survivors: f64::from(self.allied_alive) / n,
            protected_survival: protect.map(|_| f64::from(self.survived) / n),
        }
    }
    fn rank(&self) -> impl Ord {
        (
            self.wins,
            Reverse(self.losses),
            self.survived,
            self.remaining,
            self.allied_alive,
            self.pace,
        )
    }
}

type Layout = Vec<usize>;
struct Candidate {
    layout: Layout,
    trial: Trial,
    modifications: usize,
}

fn rank(pool: &mut [Candidate]) {
    pool.sort_unstable_by(|a, b| {
        b.trial
            .rank()
            .cmp(&a.trial.rank())
            .then_with(|| a.modifications.cmp(&b.modifications))
            .then_with(|| a.layout.cmp(&b.layout))
    });
}

struct Search<'a> {
    base: &'a Prepared,
    settings: &'a Settings,
    budget: Budget,
    origin: Layout,
    locked: [bool; HALF],
    seen: BTreeSet<Layout>,
    pool: Vec<Candidate>,
    rejected: usize,
}

impl Search<'_> {
    fn request_at(&self, layout: &[usize]) -> Request {
        let mut r = self.base.request.clone();
        for (actor, &cell) in r.board.iter_mut().zip(layout) {
            actor.at = Tile::from_global(HALF + cell)
                .expect("local cell in range")
                .1
                .label();
        }
        r
    }
    fn expand(&mut self, layout: &[usize]) {
        let mut occupant = [None; HALF];
        for (id, &pos) in layout.iter().enumerate() {
            occupant[pos] = Some(id);
        }
        for (i, &from) in layout.iter().enumerate() {
            if self.locked[i] {
                continue;
            }
            for (to, &other) in occupant.iter().enumerate() {
                if self.settings.keep_rows && (from / (2 * COLUMNS)) != (to / (2 * COLUMNS)) {
                    continue;
                }
                // Include each swap once. No swapping into a locked square.
                if let Some(j) = other {
                    if j <= i || self.locked[j] {
                        continue;
                    }
                    let team = &self.base.teams[0];
                    let members = &team.members;
                    // A protected actor has its own objective, and duplicate
                    // glove holders draw separate loadouts keyed by actor order.
                    let protected = self.settings.protect.is_some_and(|p| p == i || p == j);
                    let random_gear =
                        matches!(team.gear[i].as_slice(), [Gear::Thief | Gear::RadiantThief]);
                    if !protected
                        && !random_gear
                        && members[i].id == members[j].id
                        && members[i].star == members[j].star
                        && members[i].items == members[j].items
                        && members[i].timed_items == members[j].timed_items
                        && team.unit_histories[i] == team.unit_histories[j]
                    {
                        continue;
                    }
                }
                let mut next = layout.to_vec();
                next[i] = to;
                if let Some(j) = other {
                    next[j] = from;
                }
                if !self.seen.insert(next.clone()) {
                    continue;
                }
                let Ok(plan) = self.request_at(&next).prepare() else {
                    self.rejected += 1;
                    continue;
                };
                let modifications = next
                    .iter()
                    .zip(&self.origin)
                    .filter(|(a, b)| a != b)
                    .count();
                let trial = Trial::run(
                    &plan,
                    self.base.request.seed,
                    self.budget.screen_runs,
                    self.settings.protect,
                );
                self.pool.push(Candidate {
                    layout: next,
                    trial,
                    modifications,
                });
            }
        }
    }
}

impl Prepared {
    pub fn optimize(&self, settings: &Settings) -> Result<Recommendations, String> {
        let budget = settings.effort.budget();
        let n = self.request.board.len();
        let mut locked = [false; HALF];
        for &actor in &settings.locked {
            if actor >= n || locked[actor] {
                return Err("锁定棋子编号越界或重复".into());
            }
            locked[actor] = true;
        }
        if settings.protect.is_some_and(|i| i >= n) {
            return Err("优先保护的棋子必须是我方开局实例".into());
        }
        let seed = self.request.seed;
        let training_seed = seed
            .checked_add(budget.screen_runs)
            .ok_or("搜索种子超过 u32 范围")?;
        let validation_seed = training_seed
            .checked_add(budget.shortlist_runs)
            .ok_or("搜索种子超过 u32 范围")?;
        validation_seed
            .checked_add(budget.validation_runs - 1)
            .ok_or("复测种子超过 u32 范围")?;

        let origin: Layout = self.teams[0]
            .members
            .iter()
            .map(|m| m.cell - HALF)
            .collect();
        let mut search = Search {
            base: self,
            settings,
            budget,
            origin: origin.clone(),
            locked,
            seen: BTreeSet::from([origin.clone()]),
            pool: vec![],
            rejected: 0,
        };
        search.expand(&origin);
        if search.pool.is_empty() {
            return Err("没有可调整的合法站位，请减少锁定棋子或放开前后排限制".into());
        }
        if budget.beam > 0 {
            rank(&mut search.pool);
            let frontier: Vec<_> = search
                .pool
                .iter()
                .take(budget.beam)
                .map(|c| c.layout.clone())
                .collect();
            for layout in frontier {
                search.expand(&layout)
            }
        }
        let unique_candidates = search.pool.len();
        rank(&mut search.pool);
        search.pool.truncate(budget.shortlist);
        let shortlisted = search.pool.len();
        let train =
            |p: &Prepared| Trial::run(p, training_seed, budget.shortlist_runs, settings.protect);
        let validate =
            |p: &Prepared| Trial::run(p, validation_seed, budget.validation_runs, settings.protect);
        let before_train = train(self);
        let mut finalists = std::mem::take(&mut search.pool);
        for c in &mut finalists {
            c.trial = train(&search.request_at(&c.layout).prepare()?);
        }
        rank(&mut finalists);
        finalists.truncate(5);
        let before = validate(self);
        let mut proposals = vec![];
        for candidate in finalists {
            let request = search.request_at(&candidate.layout);
            let changes = request
                .board
                .iter()
                .zip(&self.teams[0].members)
                .filter(|(entry, member)| entry.at != member.at)
                .map(|(entry, m)| Change {
                    actor: m.actor,
                    name: m.name,
                    from: m.at.clone(),
                    to: entry.at.clone(),
                })
                .collect();
            let after = validate(&request.prepare()?);
            let (mut gained, mut lost) = (0, 0);
            let (mut first_gain_seed, mut first_loss_seed) = (None, None);
            for (i, (&a, &b)) in before.results.iter().zip(&after.results).enumerate() {
                if a != Outcome::Board && b == Outcome::Board {
                    gained += 1;
                    first_gain_seed.get_or_insert(validation_seed + i as u32);
                }
                if a == Outcome::Board && b != Outcome::Board {
                    lost += 1;
                    first_loss_seed.get_or_insert(validation_seed + i as u32);
                }
            }
            proposals.push(Proposal {
                request,
                changes,
                training: candidate.trial.stats(settings.protect),
                validation: after.stats(settings.protect),
                gained,
                lost,
                first_gain_seed,
                first_loss_seed,
                paired_p: paired_p(gained, lost),
                win_rate_delta: (f64::from(gained) - f64::from(lost))
                    / f64::from(budget.validation_runs),
            });
        }
        let simulated = unique_candidates as u64 * u64::from(budget.screen_runs)
            + (1 + shortlisted as u64) * u64::from(budget.shortlist_runs)
            + (1 + proposals.len() as u64) * u64::from(budget.validation_runs);
        let recommended = proposals
            .first()
            .filter(|p| {
                p.training.wins > before_train.wins && p.gained > p.lost && p.paired_p <= 0.05
            })
            .map(|_| 0);
        Ok(Recommendations {
            request: self.request.clone(),
            settings: settings.clone(),
            budget,
            validation_seed,
            unique_candidates,
            rejected: search.rejected,
            simulated,
            baseline_training: before_train.stats(settings.protect),
            baseline_validation: before.stats(settings.protect),
            recommended,
            proposals,
        })
    }
}
