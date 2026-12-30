use crate::board::{Side, Tile, HALF};
use crate::catalog::{Reference, CATALOG};
use s19sim::{
    combat::{
        Augment, AugmentHistory, Battle, Gear, InstrumentCoverage, Model, OpeningChoices,
        Selection, StudyInputs,
    },
    profile::{Ruleset, Tuning},
    rules::{Piece, PVP, RULES},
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

pub(crate) struct Team {
    pub pieces: Vec<Piece>,
    pub gear: Vec<Vec<Gear>>,
    pub choices: OpeningChoices,
    pub instruments: InstrumentCoverage,
    pub instrument_cells: Vec<i32>,
    pub members: Vec<Member>,
    pub traits: Vec<TraitCount>,
}
pub struct Prepared {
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
        let instrument_cells = if opts.auto_instruments {
            s19sim::season::suggested_instruments(&pieces, &gear)
        } else {
            tiles(&opts.instruments)?
        };
        let instruments = InstrumentCoverage::with_gear(&pieces, &instrument_cells, &gear)?;
        let copies = tiles(&opts.copies)?;
        let opt_cell = |label: &Option<String>| {
            label
                .as_ref()
                .map(|s| Tile::parse(s).map(Tile::local))
                .transpose()
        };
        let idol = opt_cell(&opts.idol)?;
        for &cell in instrument_cells
            .iter()
            .chain(copies.iter())
            .chain(idol.iter())
        {
            if !cells.insert(cell) {
                return Err("棋子、乐器、雕像或分身位置重叠".into());
            }
        }
        let bias = |r: &Option<Reference>| {
            r.as_ref()
                .map(|s| CATALOG.hero(s).map(|h| h.key))
                .transpose()
        };
        let choices = Selection {
            first: bias(&opts.first_bias)?,
            second: bias(&opts.second_bias)?,
            big_solo: opts.big_solo,
            ..Default::default()
        }
        .checked_with_gear(&pieces, &gear, MODEL)?
        .modifiers(
            &pieces,
            &gear,
            MODEL,
            opts.level,
            opt_cell(&opts.spotlight)?,
        )?
        .with_true_side(
            &pieces,
            &gear,
            MODEL,
            opts.true_side.as_ref().map(|s| matches!(s, Track::B)),
        )?
        .with_idol(&pieces, &gear, MODEL, idol)?
        .with_copies(&pieces, &copies, MODEL)?;

        Ok(Self {
            pieces,
            gear,
            members,
            choices,
            traits,
            instruments,
            instrument_cells,
        })
    }
}

impl Request {
    pub fn prepare(&self) -> Result<Prepared, String> {
        check_star(self.star)?;
        if !(250..=3000).contains(&self.through_width_permille) {
            return Err("through_width_permille 的实验范围为 250 至 3000".into());
        }
        let stage = validate_round(&self.round)?;
        let board = Team::new(Side::Board, &self.board, &self.board_options, 0, self.star)
            .map_err(|e| format!("board – {e}"))?;
        let opponent = Team::new(
            Side::Opponent,
            &self.opponent,
            &self.opponent_options,
            self.board.len(),
            self.star,
        )
        .map_err(|e| format!("opponent – {e}"))?;
        for (side, t, tags) in [
            ("board", &board, &self.augments),
            ("opponent", &opponent, &self.opponent_augments),
        ] {
            if tags.len() > 3 || tags.iter().collect::<BTreeSet<_>>().len() != tags.len() {
                return Err(format!("{side} 的强化不可重复且至多三个"));
            }
            Augment::validate_forms(&t.pieces, &t.gear, tags, MODEL, t.choices.has_idol())
                .and_then(|()| {
                    AugmentHistory::default().check(&t.pieces, &t.gear, tags, t.choices, MODEL)
                })
                .map_err(|e| format!("{side} – {e}"))?;
        }
        Ok(Prepared {
            teams: [board, opponent],
            stage,
            request: self.clone(),
            tuning: Tuning {
                ruleset: self.profile,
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
            augments: [&self.request.augments, &self.request.opponent_augments],
            ..Default::default()
        }
    }
}
