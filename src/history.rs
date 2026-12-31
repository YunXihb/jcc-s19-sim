//! Translation, validation, and canonicalization of ADR-004 pre-battle history inputs (IN-02).
use crate::{
    board::Tile,
    catalog::{Reference, CATALOG},
    input::{Placement, SideHistoryInput, UnitBoostsInput, MODEL},
};
use s19sim::{
    combat::{Augment, AugmentHistory, Gear, HolderHistory, OpeningChoices, StatuePanel},
    rules::Piece,
    season::items::Boosts,
};

/// Coordinate-free canonical summary of side history used for Thief's Gloves RNG symmetry.
#[derive(Clone, Eq, PartialEq, Ord, PartialOrd, Default)]
pub(crate) struct CanonicalHistory {
    pvp_rounds: Option<u8>,
    interest: Option<u16>,
    lost_health: Option<u16>,
    executions: Option<u16>,
    gifts: Option<u16>,
    bling: Option<u16>,
    idol_takedowns: Option<u16>,
    shared_trait: Option<u8>,
    lightning_kills: Option<u16>,
    fan_stars: Option<u16>,
    heat: Option<u16>,
    roll_health: Option<u16>,
    solo_leveling: bool,
    extra_spot_count: usize,
    statue_panel: Option<StatuePanel>,
}

/// Coordinate-free per-unit history summary attached to each unit in the Thief's Gloves key.
#[derive(Clone, Eq, PartialEq, Ord, PartialOrd, Default)]
pub(crate) struct CanonicalUnitHistory {
    four_cost_bonus: bool,
    running_wild: bool,
    fights: u8,
    hats: Option<u16>,
    cap_takedowns: u16,
    blade_takedowns: u16,
    heart_intervals: u16,
    cooking_grants: u16,
    ribbon_kills: u16,
    sword_takedowns: u16,
    spent_beats: Option<u16>,
    fame: Option<u16>,
    quest_gold: Option<u16>,
    boosts: Option<UnitBoostsInput>,
}

impl CanonicalUnitHistory {
    pub(crate) fn from_placement(p: &Placement) -> Self {
        let mut out = Self {
            four_cost_bonus: p.four_cost_bonus,
            running_wild: p.running_wild,
            ..Default::default()
        };
        if let Some(h) = &p.history {
            out.fights = h.fights;
            out.hats = h.hats;
            out.cap_takedowns = h.cap_takedowns;
            out.blade_takedowns = h.blade_takedowns;
            out.heart_intervals = h.heart_intervals;
            out.cooking_grants = h.cooking_grants;
            out.ribbon_kills = h.ribbon_kills;
            out.sword_takedowns = h.sword_takedowns;
            out.spent_beats = h.spent_beats;
            out.fame = h.fame;
            out.quest_gold = h.quest_gold;
            out.boosts = h.boosts.filter(|b| !b.is_empty());
        }
        out
    }
}

pub(crate) struct BuiltHistory {
    pub raw: Option<AugmentHistory>,
    pub canonical: CanonicalHistory,
    pub any_cappa_hats_omitted: bool,
}

fn resolve_shared_trait(r: &Reference) -> Result<u8, String> {
    let matched = CATALOG.traits.iter().find(|t| match r {
        Reference::Id(n) => *n == t.id,
        Reference::Text(s) => s.trim() == t.name || s.trim().parse::<u32>().ok() == Some(t.id),
    });
    match matched {
        Some(t) => match t.group {
            Some(group) if group < 27 => Ok(group as u8),
            _ => Err(format!(
                "羁绊「{}」({}) 不是常规共享羁绊，请填写常规羁绊名称或编号（requires a valid group index）",
                t.name, t.id
            )),
        },
        None => Err(format!(
            "未识别的共享羁绊 {r:?}，请填写图鉴中的常规羁绊中文名或编号（requires a valid group index）"
        )),
    }
}

fn to_boosts(b: UnitBoostsInput) -> Boosts {
    Boosts {
        armor_mr: b.armor_mr,
        attack_speed: b.attack_speed,
        regen: b.regen,
        ap: b.ap,
        ad: b.ad,
        health: b.health,
        health_pct: b.health_pct,
        contract: b.contract,
    }
}

fn has_any_history(h: &AugmentHistory) -> bool {
    h.fan_stars.is_some()
        || h.solo_leveling
        || h.roll_health.is_some()
        || h.heat.is_some()
        || h.pvp_rounds.is_some()
        || h.interest.is_some()
        || h.lost_health.is_some()
        || h.executions.is_some()
        || h.gifts.is_some()
        || h.bling.is_some()
        || h.idol_takedowns.is_some()
        || h.lightning_kills.is_some()
        || h.four_cost_cell.is_some()
        || h.shared_trait.is_some()
        || !h.extra_spots.is_empty()
        || !h.running_wild.is_empty()
        || !h.units.is_empty()
        || h.statue_panel.is_some()
}

fn check_required_augment_counters(
    opts_path: &str,
    tags: &[Augment],
    is_b_side: bool,
    h: &AugmentHistory,
) -> Result<(), String> {
    use Augment::*;
    let has = |a| tags.contains(&a);
    let pairs: [(&str, &str, bool, bool); 7] = [
        (
            "早学早用 (early_learnings)",
            "pvp_rounds",
            has(EarlyLearnings),
            h.pvp_rounds.is_some(),
        ),
        (
            "投资策略 (investment_strategy / investment_strategy_ii)",
            "interest",
            has(InvestmentStrategy) || has(InvestmentStrategyIi),
            h.interest.is_some(),
        ),
        (
            "绝地翻盘 (comeback_story)",
            "lost_health",
            has(ComebackStory),
            h.lost_health.is_some(),
        ),
        (
            "风暴聚集 (gathering_storm)",
            "executions",
            has(GatheringStorm),
            h.executions.is_some(),
        ),
        (
            "永燃星火 (forever_burning_brighter)",
            "gifts",
            has(ForeverBurningBrighter),
            h.gifts.is_some(),
        ),
        (
            "化痛为爱 A 面 (pain_into_passion)",
            "bling",
            has(PainIntoPassion) && !is_b_side,
            h.bling.is_some(),
        ),
        (
            "死亡使者 (deathbringer)",
            "idol_takedowns",
            has(Deathbringer),
            h.idol_takedowns.is_some(),
        ),
    ];
    for (aug_label, field, required, provided) in pairs {
        if required && !provided {
            return Err(format!(
                "已选强化「{aug_label}」，请填写 {opts_path}.history.{field}（即使为 0 也须显式填写）（prior augment counters）"
            ));
        }
        if !required && provided {
            return Err(format!(
                "{opts_path}.history.{field} 仅在选择「{aug_label}」时允许填写（prior augment counters）"
            ));
        }
    }
    if has(WeStickTogether) && h.shared_trait.is_none() {
        return Err(format!(
            "已选强化「众志成城 (we_stick_together)」，请填写 {opts_path}.history.shared_trait（常规羁绊中文名或编号）（requires a valid group index）"
        ));
    }
    if !has(WeStickTogether) && h.shared_trait.is_some() {
        return Err(format!(
            "{opts_path}.history.shared_trait 仅在选择「众志成城 (we_stick_together)」时允许填写（requires a valid group index）"
        ));
    }
    Ok(())
}

/// Build and validate `AugmentHistory` for one side, binding unit-level flags by deployment cell.
#[allow(clippy::too_many_arguments)]
pub(crate) fn build(
    opts_path: &str,
    placements: &[Placement],
    pieces: &[Piece],
    validation_gear: &[Vec<Gear>],
    tags: &[Augment],
    choices: OpeningChoices,
    is_b_side: bool,
    side_history: Option<&SideHistoryInput>,
) -> Result<BuiltHistory, String> {
    let mut out = AugmentHistory::default();
    let mut any_cappa_hats_omitted = false;

    // 1. Unit-level flags and personal histories (instance-bound by local deployment cell).
    let mut four_cost_holders = Vec::new();
    for ((placement, piece), gear) in placements.iter().zip(pieces).zip(validation_gear) {
        let cell = piece.2;
        if gear.contains(&Gear::CappaJuice)
            && placement.history.as_ref().and_then(|h| h.hats).is_none()
        {
            any_cappa_hats_omitted = true;
        }
        if placement.four_cost_bonus {
            four_cost_holders.push(cell);
        }
        if placement.running_wild {
            out.running_wild.push(cell);
        }
        if let Some(uh) = &placement.history {
            if !uh.is_empty() {
                out.units.push(HolderHistory {
                    colors: Vec::new(),
                    boosts: uh.boosts.map(to_boosts).unwrap_or_default(),
                    cell,
                    fights: uh.fights,
                    cap_takedowns: uh.cap_takedowns,
                    hats: uh.hats,
                    blade_takedowns: uh.blade_takedowns,
                    heart_intervals: uh.heart_intervals,
                    cooking_grants: uh.cooking_grants,
                    ribbon_kills: uh.ribbon_kills,
                    sword_takedowns: uh.sword_takedowns,
                    spent_beats: uh.spent_beats,
                    fame: uh.fame,
                    quest_gold: uh.quest_gold,
                });
            }
        }
    }
    if four_cost_holders.len() > 1 {
        return Err("四之力（four_cost_bonus）每方至多指定 1 枚四费棋子".into());
    }
    out.four_cost_cell = four_cost_holders.first().copied();
    if out.running_wild.len() > 2 {
        return Err("狂野奔腾（running_wild）每方至多指定 2 枚携装 K/DA 棋子".into());
    }

    // 2. Side-level history fields.
    if let Some(sh) = side_history {
        out.pvp_rounds = sh.pvp_rounds;
        out.interest = sh.interest;
        out.lost_health = sh.lost_health;
        out.executions = sh.executions;
        out.gifts = sh.gifts;
        out.bling = sh.bling;
        out.idol_takedowns = sh.idol_takedowns;
        out.shared_trait = sh
            .shared_trait
            .as_ref()
            .map(resolve_shared_trait)
            .transpose()?;
        out.lightning_kills = sh.lightning_kills;
        out.fan_stars = sh.fan_stars;
        out.heat = sh.heat;
        out.roll_health = sh.roll_health;
        out.solo_leveling = sh.solo_leveling;
        out.statue_panel = sh.statue_panel;
        out.extra_spots = sh
            .extra_spots
            .iter()
            .map(|s| Tile::parse(s).map(Tile::local))
            .collect::<Result<Vec<_>, _>>()?;
    }

    // 3. Explicit Chinese diagnostics for the 9 history-requiring augments, then core validation.
    check_required_augment_counters(opts_path, tags, is_b_side, &out)?;
    out.check(pieces, validation_gear, tags, choices, MODEL)
        .map_err(str::to_string)?;

    let canonical = CanonicalHistory {
        pvp_rounds: out.pvp_rounds,
        interest: out.interest,
        lost_health: out.lost_health,
        executions: out.executions,
        gifts: out.gifts,
        bling: out.bling,
        idol_takedowns: out.idol_takedowns,
        shared_trait: out.shared_trait,
        lightning_kills: out.lightning_kills,
        fan_stars: out.fan_stars,
        heat: out.heat,
        roll_health: out.roll_health,
        solo_leveling: out.solo_leveling,
        extra_spot_count: out.extra_spots.len(),
        statue_panel: out.statue_panel,
    };

    Ok(BuiltHistory {
        raw: has_any_history(&out).then_some(out),
        canonical,
        any_cappa_hats_omitted,
    })
}
