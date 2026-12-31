use crate::board::{Side, Tile, HALF};
use crate::catalog::{Reference, CATALOG};
use s19sim::{
    combat::{
        Augment, AugmentHistory, Battle, Gear, GearEvent, InstrumentCoverage, Model,
        OpeningChoices, Selection, StudyInputs,
    },
    profile::{KennenBlock, Ruleset, Tuning},
    rng::Random,
    rules::{Piece, PVP, RULES},
    season::items::Holder,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const MODEL: Model = Model::Calibrated;
fn default_star() -> usize {
    2
}
fn default_round() -> String {
    "4-1".into()
}
fn default_rules() -> Ruleset {
    Ruleset::Jcc
}
fn default_width() -> u16 {
    1000
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    #[serde(default = "default_rules", alias = "version")]
    pub profile: Ruleset,
    #[serde(default)]
    pub seed: u32,
    #[serde(default = "default_round")]
    pub round: String,
    #[serde(default = "default_star")]
    pub star: usize,
    #[serde(default)]
    pub review: bool,
    #[serde(default = "default_width")]
    pub through_width_permille: u16,
    #[serde(default, skip_serializing_if = "KennenBlock::is_standard")]
    pub kennen_block: KennenBlock,
    pub board: Vec<Placement>,
    pub opponent: Vec<Placement>,
    #[serde(default)]
    pub augments: Vec<Augment>,
    #[serde(default, alias = "opponentAugments")]
    pub opponent_augments: Vec<Augment>,
    #[serde(default)]
    pub board_options: Options,
    #[serde(default)]
    pub opponent_options: Options,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Placement {
    pub hero: Reference,
    pub at: String,
    #[serde(default)]
    pub star: Option<usize>,
    #[serde(default)]
    pub items: Vec<Reference>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timed_items: Vec<crate::timed::TimedItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Options {
    pub level: u8,
    pub instruments: Vec<String>,
    pub auto_instruments: bool,
    pub idol: Option<String>,
    pub copies: Vec<String>,
    pub spotlight: Option<String>,
    pub true_side: Option<Track>,
    pub first_bias: Option<Reference>,
    pub second_bias: Option<Reference>,
    pub big_solo: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Track {
    A,
    B,
}

#[derive(Debug, Clone, Serialize)]
pub struct Member {
    pub actor: usize,
    pub side: Side,
    pub id: u32,
    pub key: usize,
    pub name: &'static str,
    pub star: usize,
    pub at: String,
    pub cell: usize,
    pub items: Vec<u32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub timed_items: Vec<crate::timed::ScheduledItem>,
}
#[derive(Debug, Serialize)]
pub struct TraitCount {
    pub id: u32,
    pub name: &'static str,
    pub count: usize,
    pub tier: usize,
    pub count_by_stars: bool,
    pub engine_group: Option<usize>,
}

#[derive(Clone, Eq, PartialEq, Ord, PartialOrd)]
pub(crate) struct CanonicalOptions {
    level: u8,
    idol: Option<i32>,
    copies: Vec<i32>,
    spotlight: Option<i32>,
    true_side: Option<bool>,
    first_bias: Option<usize>,
    second_bias: Option<usize>,
    big_solo: bool,
}

pub(crate) struct Team {
    pub pieces: Vec<Piece>,
    pub gear: Vec<Vec<Gear>>,
    gear_events: Vec<GearEvent>,
    pub choices: OpeningChoices,
    pub instruments: InstrumentCoverage,
    pub instrument_cells: Vec<i32>,
    pub canonical_options: CanonicalOptions,
    pub members: Vec<Member>,
    pub traits: Vec<TraitCount>,
}
pub struct Prepared {
    pub(crate) gear_events: Vec<GearEvent>,
    pub(crate) teams: [Team; 2],
    pub(crate) stage: usize,
    pub(crate) tuning: Tuning,
    pub(crate) request: Request,
}

fn validate_round(s: &str) -> Result<usize, String> {
    let (a, b) = s.split_once('-').ok_or("回合请使用 4-1 这样的格式")?;
    let stage = a.parse::<usize>().map_err(|_| "阶段必须为 2 至 8")?;
    if !(2..=8).contains(&stage)
        || a != stage.to_string()
        || !matches!(b, "1" | "2" | "3" | "5" | "6")
    {
        return Err(format!("不支持的玩家对战回合 {s:?}"));
    }
    Ok(stage)
}

fn check_star(n: usize) -> Result<(), String> {
    if !(1..=3).contains(&n) {
        return Err("当前图鉴适配范围为一至三星".into());
    }
    Ok(())
}

fn tiles(v: &[String]) -> Result<Vec<i32>, String> {
    v.iter().map(|s| Tile::parse(s).map(Tile::local)).collect()
}

impl Team {
    fn new(
        side: Side,
        placements: &[Placement],
        opts: &Options,
        base: usize,
        star: usize,
    ) -> Result<Self, String> {
        if placements.is_empty() || placements.len() > HALF {
            return Err(format!("每方应有 1 至 {HALF} 枚棋子"));
        }
        let mut cells = BTreeSet::new();
        let mut members = vec![];
        let mut pieces = vec![];
        let mut gear = vec![];
        let mut gear_events = vec![];
        let mut groups: BTreeMap<u32, BTreeMap<usize, usize>> = BTreeMap::new();
        for (n, v) in placements.iter().enumerate() {
            let at = Tile::parse(&v.at)?;
            if !cells.insert(at.local()) {
                return Err(format!("站位 {} 重复", at.label()));
            }
            let h = CATALOG.hero(&v.hero)?;
            let rank = v.star.unwrap_or(star);
            check_star(rank)?;
            let mut ids = vec![];
            let mut loadout: Vec<Gear> = vec![];
            let mut traits = h.traits.clone();
            if v.items.len() > 3 {
                return Err(format!("{} 装备超过三件", h.name));
            }
            for r in &v.items {
                let item = CATALOG.item(r)?;
                if matches!(item.tag, Gear::Thief | Gear::RadiantThief) && v.items.len() > 1 {
                    return Err(format!(
                        "{} 的 {} 占用全部三个装备格，不能与其他装备同装",
                        h.name, item.name
                    ));
                }
                if item.tag == Gear::Horn && h.key != 34 {
                    return Err(format!("{} 只能由巴德携带", item.name));
                }
                if item.tag == Gear::ScrollOfTheBeast && !RULES.units[h.key].has(26) {
                    return Err(format!("{} 只能由国风棋子携带", item.name));
                }
                if loadout
                    .iter()
                    .any(|&g| item.tag.conflicts(g) || (item.tag.component() && g.component()))
                {
                    return Err(format!(
                        "{} 的装备 {} 与已有装备冲突，或需要先合成",
                        h.name, item.name
                    ));
                }
                if let Some(id) = item.trait_id {
                    if traits.contains(&id)
                        || item.tag.group().is_some_and(|g| RULES.units[h.key].has(g))
                    {
                        return Err(format!("{} 已有 {} 对应的羁绊", h.name, item.name));
                    }
                    traits.push(id);
                }
                ids.push(item.id);
                loadout.push(item.tag);
            }
            for trait_id in traits {
                let level = groups
                    .entry(trait_id)
                    .or_default()
                    .entry(h.key)
                    .or_default();
                *level = (*level).max(rank);
            }
            members.push(Member {
                actor: base + n,
                side,
                id: h.id,
                key: h.key,
                name: &h.name,
                star: rank,
                at: at.label(),
                cell: at.global(side),
                items: ids,
                timed_items: crate::timed::prepare(
                    &v.timed_items,
                    base + n,
                    h,
                    &loadout,
                    &mut gear_events,
                )
                .map_err(|e| format!("{} {} – {e}", h.name, at.label()))?,
            });
            pieces.push(Piece(h.key, rank, at.local(), vec![]));
            gear.push(loadout);
        }
        let traits = CATALOG
            .traits
            .iter()
            .filter_map(|t| {
                let owners = groups.get(&t.id)?;
                let count_by_stars = t.id == 507;
                let count = if count_by_stars {
                    owners.values().sum()
                } else {
                    owners.len()
                };
                let tier = t
                    .thresholds
                    .iter()
                    .copied()
                    .filter(|&v| v <= count)
                    .max()
                    .unwrap_or(0);
                Some(TraitCount {
                    id: t.id,
                    name: &t.name,
                    count,
                    tier,
                    count_by_stars,
                    engine_group: t.group,
                })
            })
            .collect();
        if opts.auto_instruments && !opts.instruments.is_empty() {
            return Err("不能同时指定乐器位置和自动放置".into());
        }
        let copies = tiles(&opts.copies)?;
        let opt_cell = |label: &Option<String>| {
            label
                .as_ref()
                .map(|s| Tile::parse(s).map(Tile::local))
                .transpose()
        };
        let idol = opt_cell(&opts.idol)?;
        let mut reserved = 0u32;
        for &cell in copies.iter().chain(idol.iter()) {
            if !cells.insert(cell) {
                return Err("棋子、乐器、雕像或分身位置重叠".into());
            }
            reserved |= 1u32 << cell;
        }
        let instrument_cells = if opts.auto_instruments {
            s19sim::season::suggested_instruments_avoiding(&pieces, &gear, reserved)
        } else {
            tiles(&opts.instruments)?
        };
        let instruments = InstrumentCoverage::with_gear(&pieces, &instrument_cells, &gear)?;
        for &cell in &instrument_cells {
            if !cells.insert(cell) {
                return Err("棋子、乐器、雕像或分身位置重叠".into());
            }
        }
        let bias = |r: &Option<Reference>| {
            r.as_ref()
                .map(|s| CATALOG.hero(s).map(|h| h.key))
                .transpose()
        };
        let spotlight = opt_cell(&opts.spotlight)?;
        let true_side = opts.true_side.as_ref().map(|s| matches!(s, Track::B));
        let first_bias = bias(&opts.first_bias)?;
        let second_bias = bias(&opts.second_bias)?;
        let choices = Selection {
            first: first_bias,
            second: second_bias,
            big_solo: opts.big_solo,
            ..Default::default()
        }
        .checked_with_gear(&pieces, &gear, MODEL)?
        .modifiers(&pieces, &gear, MODEL, opts.level, spotlight)?
        .with_true_side(&pieces, &gear, MODEL, true_side)?
        .with_idol(&pieces, &gear, MODEL, idol)?
        .with_copies(&pieces, &copies, MODEL)?;
        let mut sorted_copies = copies;
        sorted_copies.sort_unstable();
        let canonical_options = CanonicalOptions {
            level: opts.level,
            idol,
            copies: sorted_copies,
            spotlight,
            true_side,
            first_bias,
            second_bias,
            big_solo: opts.big_solo,
        };

        Ok(Self {
            pieces,
            gear,
            gear_events,
            members,
            choices,
            traits,
            instruments,
            instrument_cells,
            canonical_options,
        })
    }
}

/// Editing a draft may leave one side empty. No placeholder unit is inserted
/// and incomplete drafts can never be passed to the combat model.
#[derive(Debug, Serialize, Default)]
pub struct DraftSide {
    pub members: Vec<Member>,
    pub traits: Vec<TraitCount>,
    pub instruments: Vec<i32>,
}

impl Request {
    fn stage(&self) -> Result<usize, String> {
        check_star(self.star)?;
        if self.profile != Ruleset::Jcc && !self.kennen_block.is_standard() {
            return Err("凯南格挡实验只适用于国服规则，请关闭实验或改用 jcc-19.4".into());
        }
        if !(250..=3000).contains(&self.through_width_permille) {
            return Err("through_width_permille 的实验范围为 250 至 3000".into());
        }
        validate_round(&self.round)
    }
    fn team(&self, side: Side) -> Result<Team, String> {
        let (label, units, options, base, tags) = match side {
            Side::Board => ("board", &self.board, &self.board_options, 0, &self.augments),
            Side::Opponent => (
                "opponent",
                &self.opponent,
                &self.opponent_options,
                self.board.len(),
                &self.opponent_augments,
            ),
        };
        let t = Team::new(side, units, options, base, self.star)
            .map_err(|e| format!("{label} – {e}"))?;
        if tags.len() > 3 || tags.iter().collect::<BTreeSet<_>>().len() != tags.len() {
            return Err(format!("{label} 的强化不可重复且至多三个"));
        }
        let validation_gear: Vec<Vec<Gear>> = t
            .gear
            .iter()
            .map(|g| match g.as_slice() {
                [tag @ (Gear::Thief | Gear::RadiantThief)] => vec![*tag, *tag, *tag],
                _ => g.clone(),
            })
            .collect();
        Augment::validate_forms(
            &t.pieces,
            &validation_gear,
            tags,
            MODEL,
            t.choices.has_idol(),
        )
        .and_then(|()| {
            AugmentHistory::default().check(&t.pieces, &validation_gear, tags, t.choices, MODEL)
        })
        .map_err(|e| format!("{label} – {e}"))?;
        Ok(t)
    }
    pub fn preview(&self) -> Result<[DraftSide; 2], String> {
        self.stage()?;
        let inspect = |side, empty| -> Result<DraftSide, String> {
            if empty {
                return Ok(DraftSide::default());
            }
            let t = self.team(side)?;
            Ok(DraftSide {
                members: t.members,
                traits: t.traits,
                instruments: t.instrument_cells,
            })
        };
        Ok([
            inspect(Side::Board, self.board.is_empty())?,
            inspect(Side::Opponent, self.opponent.is_empty())?,
        ])
    }

    pub fn prepare(&self) -> Result<Prepared, String> {
        let stage = self.stage()?;
        let mut board = self.team(Side::Board)?;
        let mut opponent = self.team(Side::Opponent)?;
        let mut gear_events = std::mem::take(&mut board.gear_events);
        gear_events.append(&mut opponent.gear_events);
        Ok(Prepared {
            gear_events,
            teams: [board, opponent],
            stage,
            request: self.clone(),
            tuning: Tuning {
                ruleset: self.profile,
                kennen_block: self.kennen_block,
                through_width_permille: self.through_width_permille,
            },
        })
    }

    pub fn swap_sides(&mut self) {
        std::mem::swap(&mut self.augments, &mut self.opponent_augments);
        std::mem::swap(&mut self.board, &mut self.opponent);
        std::mem::swap(&mut self.board_options, &mut self.opponent_options);
    }
}

impl Prepared {
    pub(crate) fn battle(&self) -> Battle<'_> {
        Battle {
            left: &self.teams[0].pieces,
            right: &self.teams[1].pieces,
            stage: self.stage,
            perks: [&[], &[]],
            scale: 100,
            loss: PVP[self.stage],
        }
    }
    pub(crate) fn inputs(&self) -> StudyInputs<'_> {
        StudyInputs {
            gear: [&self.teams[0].gear, &self.teams[1].gear],
            instruments: self.teams.each_ref().map(|t| t.instruments),
            choices: self.teams.each_ref().map(|t| t.choices),
            tuning: self.tuning,
            gear_events: &self.gear_events,
            augments: [&self.request.augments, &self.request.opponent_augments],
            ..Default::default()
        }
    }
    // Key the item stream by the roster. A move can also move auto-placed
    // instruments, so neither coordinates nor derived coverage may enter it.
    fn gear_signature(&self, side: usize) -> impl Ord {
        let team = &self.teams[side];
        let mut units: Vec<_> = team
            .pieces
            .iter()
            .zip(&team.gear)
            .map(|(p, g)| (p.0, p.1, g.clone()))
            .collect();
        units.sort_unstable();
        let mut augs = if side == 0 {
            self.request.augments.clone()
        } else {
            self.request.opponent_augments.clone()
        };
        augs.sort_unstable();
        (units, augs, team.canonical_options.clone())
    }
    pub(crate) fn with_inputs<T>(&self, seed: u32, f: impl FnOnce(StudyInputs<'_>) -> T) -> T {
        let has_thief = self.teams.iter().any(|t| {
            t.gear
                .iter()
                .any(|g| matches!(g.as_slice(), [Gear::Thief | Gear::RadiantThief]))
        });
        if !has_thief {
            return f(self.inputs());
        }
        let order = self.gear_signature(0).cmp(&self.gear_signature(1));
        let expanded: [Vec<Vec<Gear>>; 2] = std::array::from_fn(|side| {
            // Equal rosters use matched rolls. Distinct rosters retain their
            // streams when swapping sides. Duplicate holders use input order.
            let canon_side = if side == 0 {
                order.is_gt()
            } else {
                order.is_lt()
            };
            let mut duplicates = std::collections::BTreeMap::new();
            self.teams[side]
                .pieces
                .iter()
                .zip(&self.teams[side].gear)
                .map(|(p, g)| match g.as_slice() {
                    [tag @ (Gear::Thief | Gear::RadiantThief)] => {
                        let id = if *tag == Gear::Thief { 40 } else { 130 };
                        let ordinal = duplicates.entry((p.0, p.1, id)).or_insert(0);
                        let mut rng = Random::seed(&[
                            seed,
                            0x5448_4945,
                            u32::from(canon_side),
                            p.0 as u32,
                            p.1 as u32,
                            id as u32,
                            *ordinal,
                        ]);
                        *ordinal += 1;
                        Holder {
                            items: vec![id],
                            ..Default::default()
                        }
                        .loadout(&mut rng)
                    }
                    _ => g.clone(),
                })
                .collect()
        });
        f(StudyInputs {
            gear: [&expanded[0], &expanded[1]],
            instruments: self.teams.each_ref().map(|t| t.instruments),
            choices: self.teams.each_ref().map(|t| t.choices),
            tuning: self.tuning,
            gear_events: &self.gear_events,
            augments: [&self.request.augments, &self.request.opponent_augments],
            ..Default::default()
        })
    }
}
