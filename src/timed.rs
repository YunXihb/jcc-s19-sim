//! Optional, explicitly scheduled changes during combat. These events belong
//! to a placement, so they survive moving, swapping and comparing formations.
use crate::{
    catalog::{Hero, Reference, CATALOG},
    report::STEP_MS,
};
use s19sim::combat::{Gear, GearEvent, LIMIT};
use s19sim::rules::RULES;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TimedItem {
    /// Milliseconds from the start. Non-aligned times take effect at the next tick.
    pub at_ms: u32,
    pub item: Reference,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replaces: Option<Reference>,
}

/// Normalized schedule for the editor. All identifiers are catalog numbers.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ScheduledItem {
    pub at_ms: u32,
    pub item: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaces: Option<u32>,
}

/// Generate editor choices from the same allow-list and recipes as the core.
#[derive(Serialize)]
pub struct Choice {
    pub item: u32,
    pub parts: Vec<u32>,
}

pub fn choices() -> Vec<Choice> {
    CATALOG
        .items
        .iter()
        .filter_map(|it| {
            let event = GearEvent::new(1, 0, it.tag).ok()?;
            let parts = CATALOG
                .items
                .iter()
                .filter(|p| event.replacing(p.tag).is_ok())
                .map(|p| p.id)
                .collect();
            Some(Choice { item: it.id, parts })
        })
        .collect()
}

pub(crate) fn prepare(
    steps: &[TimedItem],
    actor: usize,
    hero: &Hero,
    opening: &[Gear],
    events: &mut Vec<GearEvent>,
) -> Result<Vec<ScheduledItem>, String> {
    if steps.is_empty() {
        return Ok(vec![]);
    }
    if opening
        .iter()
        .any(|g| matches!(g, Gear::Thief | Gear::RadiantThief))
    {
        return Err("秘法手套占用全部装备格，不能安排中途穿装".into());
    }
    let mut current = opening.to_vec();
    let mut previous = 0;
    let mut schedule = vec![];
    for step in steps {
        if step.at_ms == 0 || step.at_ms > (STEP_MS * LIMIT) as u32 || step.at_ms < previous {
            return Err(format!(
                "中途装备按时间顺序填写，取值为 1 至 {} 毫秒",
                STEP_MS * LIMIT
            ));
        }
        previous = step.at_ms;
        let tick = step.at_ms.div_ceil(STEP_MS as u32) as i32;
        let item = CATALOG.item(&step.item)?;
        let mut event = GearEvent::new(tick, actor, item.tag).map_err(|_| {
            format!(
                "{} 暂不支持中途装备，可用八种散件、振奋盔甲、莫雷洛秘典和法师纹章",
                item.name
            )
        })?;
        let part = step
            .replaces
            .as_ref()
            .map(|id| CATALOG.item(id))
            .transpose()?;
        if let Some(part) = part {
            let slot = current
                .iter()
                .position(|&g| g == part.tag)
                .ok_or_else(|| format!("合成前没有装备 {}", part.name))?;
            event = event
                .replacing(part.tag)
                .map_err(|_| format!("{} 不能用来合成 {}", part.name, item.name))?;
            current.remove(slot);
        }
        if current.len() >= 3
            || current
                .iter()
                .any(|&g| item.tag.conflicts(g) || (item.tag.component() && g.component()))
        {
            return Err(format!(
                "{} 在 {} 毫秒装备格已满或存在冲突，请检查合成路径",
                hero.name, step.at_ms
            ));
        }
        if item.trait_id.is_some_and(|id| {
            hero.traits.contains(&id)
                || current.contains(&item.tag)
                || item
                    .tag
                    .group()
                    .is_some_and(|group| RULES.units[hero.key].has(group))
        }) {
            return Err(format!("{} 已有 {} 对应的羁绊", hero.name, item.name));
        }
        current.push(item.tag);
        events.push(event);
        schedule.push(ScheduledItem {
            at_ms: step.at_ms,
            item: item.id,
            replaces: part.map(|it| it.id),
        });
    }
    Ok(schedule)
}
