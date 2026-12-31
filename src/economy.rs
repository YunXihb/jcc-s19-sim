//! Side-level opening gold deposit and Gambler's Blade cap handling (IN-03).
use s19sim::combat::Gear;

/// Maximum accepted opening gold deposit in `Options.gold`.
pub(crate) const MAX_INPUT_GOLD: u16 = 1000;
/// Maximum gold converted into Gambler's Blade bonus attack speed (1% per gold, capped at 30).
pub(crate) const GAMBLER_GOLD_CAP: u8 = 30;

/// Validated side-level gold state preserving both raw input and combat cap.
#[derive(Clone, Debug, Default, Eq, PartialEq, Ord, PartialOrd)]
pub(crate) struct SideEconomy {
    pub raw_gold: Option<u16>,
    pub capped_gold: u8,
    pub per_unit: Vec<u8>,
    pub has_gambler: bool,
}

impl SideEconomy {
    pub(crate) fn build(
        raw_gold: Option<u16>,
        unit_count: usize,
        gear: &[Vec<Gear>],
    ) -> Result<Self, String> {
        if let Some(g) = raw_gold {
            if g > MAX_INPUT_GOLD {
                return Err(format!(
                    "存款金币 gold 超出范围（0 至 {MAX_INPUT_GOLD}，战斗生效上限 {GAMBLER_GOLD_CAP}），收到 {g}"
                ));
            }
        }
        let capped_gold = raw_gold.unwrap_or(0).min(u16::from(GAMBLER_GOLD_CAP)) as u8;
        let per_unit = if raw_gold.is_some() {
            vec![capped_gold; unit_count]
        } else {
            Vec::new()
        };
        let has_gambler = gear
            .iter()
            .flat_map(|items| items.iter())
            .any(|&g| g == Gear::Gambler);
        Ok(Self {
            raw_gold,
            capped_gold,
            per_unit,
            has_gambler,
        })
    }

    pub(crate) fn gambler_omitted(&self) -> bool {
        self.has_gambler && self.raw_gold.is_none()
    }

    pub(crate) fn gambler_explicit_zero(&self) -> bool {
        self.has_gambler && self.raw_gold == Some(0)
    }

    pub(crate) fn gambler_capped(&self) -> bool {
        self.has_gambler
            && self
                .raw_gold
                .is_some_and(|g| g > u16::from(GAMBLER_GOLD_CAP))
    }
}
