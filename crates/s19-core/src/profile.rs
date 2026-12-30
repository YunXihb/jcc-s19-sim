//! Per-battle numerical changes for jcc-s19-sim. The upstream table stays immutable.
use crate::rules::{Stats, RULES};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub enum Ruleset {
    #[default]
    #[serde(rename = "tft-19.1c")]
    Tft,
    #[serde(rename = "jcc-19.4", alias = "19.4")]
    Jcc,
}

#[derive(Clone, Copy, Debug)]
pub struct Tuning {
    pub ruleset: Ruleset,
    /// Total width of a through-line in thousandths of the center-to-center spacing.
    pub through_width_permille: u16,
}

impl Default for Tuning {
    fn default() -> Self {
        Self {
            ruleset: Ruleset::Tft,
            through_width_permille: 1000,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Patch {
    pub key: usize,
    pub field: String,
    pub index: usize,
    pub old: i32,
    pub value: i32,
    pub apply: bool,
}

#[derive(Deserialize)]
struct Snapshot {
    patches: Vec<Patch>,
    violin: [i32; 3],
    fourth_ad: [i32; 3],
    fourth_ap: [i32; 3],
}

static JCC: LazyLock<Snapshot> = LazyLock::new(|| {
    serde_json::from_str(include_str!("jcc-19.4.json")).expect("invalid bundled JCC snapshot")
});
static UNITS: LazyLock<Vec<Stats>> = LazyLock::new(|| {
    let mut units = RULES.units.clone();
    for change in &JCC.patches {
        let unit = &mut units[change.key];
        let field = match change.field.as_str() {
            "hp" => &mut unit.hp[change.index],
            "ad" => &mut unit.ad[change.index],
            "armor" => &mut unit.armor,
            "resist" => &mut unit.resist,
            "reach" => &mut unit.reach,
            "speed" => &mut unit.speed,
            "start" => &mut unit.start,
            "cap" => &mut unit.cap,
            _ => panic!("unrecognized field in bundled snapshot"),
        };
        assert_eq!(*field, change.old, "upstream drift for {change:?}");
        if change.apply {
            *field = change.value;
        }
    }
    units
});

pub fn panel_changes() -> &'static [Patch] {
    &JCC.patches
}

impl Ruleset {
    pub fn units(self) -> &'static [Stats] {
        match self {
            Self::Tft => &RULES.units,
            Self::Jcc => &UNITS,
        }
    }

    pub(crate) fn base_ad(self, key: usize, tier: usize, original: i32) -> i32 {
        match self {
            Self::Tft => crate::study::calibrated::attack(key, tier, original),
            Self::Jcc => original,
        }
    }

    pub(crate) fn jhin(self, tier: usize) -> (i32, i32, i32) {
        match self {
            Self::Tft => (
                [25, 38, 124][tier],
                [80, 120, 744][tier],
                [14, 21, 104][tier],
            ),
            Self::Jcc => (JCC.violin[tier], JCC.fourth_ad[tier], JCC.fourth_ap[tier]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlays_leave_synthetic_counters_and_original_snapshot_intact() {
        let (j, t) = (Ruleset::Jcc.units(), Ruleset::Tft.units());
        assert_eq!(panel_changes().len(), 31);
        assert_eq!(panel_changes().iter().filter(|p| p.apply).count(), 28);
        assert_eq!((j[55].cap, j[55].start, j[92].cap), (4, 4, 4));
        assert_eq!((j[55].hp[1], t[55].hp[1]), (1448, 1447));
        assert_eq!((j[11].cap, t[11].cap), (65, 70));
        assert_eq!(Ruleset::Jcc.jhin(1), (40, 132, 21));
        assert_eq!(Ruleset::Tft.jhin(1), (38, 120, 21));
        assert_eq!(Ruleset::Jcc.base_ad(78, 1, j[78].ad[1]), 127);
        assert_eq!(Ruleset::Tft.base_ad(78, 1, t[78].ad[1]), 128);
    }
}
