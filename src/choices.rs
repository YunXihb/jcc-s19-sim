//! Validation, preview synchronization, and canonicalization of collaboration,
//! Sona guest band, Illbeats decibel mix, and Malzahar band rarities (IN-04).
use crate::{
    board::Tile,
    catalog::{Reference, CATALOG},
    input::{Options, Track, MODEL},
};
use s19sim::{
    combat::{Augment, AugmentHistory, Band, Gear, OpeningChoices, Selection},
    rules::Piece,
    season::quests::guest_mask,
};
use std::collections::BTreeMap;

/// Total lobby collaboration presets supported by the pinned core (`0..=39`).
pub(crate) const COLLAB_COUNT: u8 = 40;
/// Catalog trait ID for `合奏` (`thresholds: [3, 5]`).
pub(crate) const COLLAB_TRAIT_ID: u32 = 355;
/// Catalog trait ID for `大触打击乐` (`thresholds: [2, 3, 4]`, engine group `18`).
pub(crate) const ILLBEATS_TRAIT_ID: u32 = 500;
/// Hero key for Sona (`7553 娑娜`).
pub(crate) const SONA_KEY: usize = 93;
/// Hero key for Malzahar (`3560 玛尔扎哈`).
pub(crate) const MALZAHAR_KEY: usize = 43;

/// Validated side-level special choice metadata shared by preview and combat.
#[derive(Clone, Default)]
pub(crate) struct ResolvedChoices {
    pub opening: OpeningChoices,
    pub collab: Option<u8>,
    pub collab_mask: u128,
    pub guest_band: Option<Band>,
    pub guest_trait_id: Option<u32>,
    pub mix: Option<[u8; 4]>,
    pub band_rarities: Vec<u8>,
    pub has_malzahar: bool,
    pub idol: Option<i32>,
    pub copies: Vec<i32>,
    pub spotlight: Option<i32>,
    pub true_side: Option<bool>,
    pub first_bias: Option<usize>,
    pub second_bias: Option<usize>,
}

impl ResolvedChoices {
    pub(crate) fn guest_band_group(&self) -> Option<u8> {
        self.guest_band.and_then(Band::group).map(|g| g as u8)
    }

    pub(crate) fn has_experimental_choices(&self) -> bool {
        self.collab.is_some()
            || self.guest_band.is_some()
            || self.mix.is_some()
            || !self.band_rarities.is_empty()
    }

    pub(crate) fn unused_band_rarities(&self) -> bool {
        !self.band_rarities.is_empty() && !self.has_malzahar
    }

    pub(crate) fn effective_band_rarities(&self) -> usize {
        if self.has_malzahar {
            self.band_rarities.len()
        } else {
            0
        }
    }

    /// Normalize decibel mix to the exact combat-effective allocation used by `s19-core::study::mix::balance`.
    pub(crate) fn effective_mix(&self, illbeats_count: usize) -> [u8; 4] {
        let budget = match illbeats_count {
            0 | 1 => return [0; 4],
            2 => 10,
            3 => 16,
            _ => 18,
        };
        let mut levels = self.mix.unwrap_or_default();
        let mut left = budget - levels.iter().map(|&x| i32::from(x)).sum::<i32>();
        for v in &mut levels {
            let current = i32::from(*v);
            let adjustment = left.clamp(-current, 10 - current);
            *v = (current + adjustment) as u8;
            left -= adjustment;
        }
        levels
    }
}

pub(crate) fn validate_collab(collab: Option<u8>) -> Result<u128, String> {
    let Some(idx) = collab else {
        return Ok(0);
    };
    if idx >= COLLAB_COUNT {
        return Err(format!(
            "合奏组合 collab 须为 0 至 {}，收到 {idx}",
            COLLAB_COUNT - 1
        ));
    }
    guest_mask(usize::from(idx)).ok_or_else(|| format!("合奏组合 collab={idx} 不存在"))
}

fn guest_band_trait_id(band: Band) -> Result<u32, String> {
    let group = band
        .group()
        .ok_or("guest_band 必须选择具体的客串乐队（ionic_spark / pentakill / heartsteel / true_damage / kda）")?;
    CATALOG
        .traits
        .iter()
        .find(|t| t.group == Some(group))
        .map(|t| t.id)
        .ok_or_else(|| format!("未在图鉴中找到客串乐队组 {group}"))
}

/// Validate `Selection` + `collab` + `guest_band` + `band_rarities` using the pinned core.
pub(crate) fn build(
    pieces: &[Piece],
    gear: &[Vec<Gear>],
    opts: &Options,
    collab: Option<u8>,
    occupied_cells: &mut std::collections::BTreeSet<i32>,
) -> Result<ResolvedChoices, String> {
    let collab_mask = validate_collab(collab)?;

    let guest_trait_id = if let Some(band) = opts.guest_band {
        let tid = guest_band_trait_id(band)?;
        let sona_count = pieces.iter().filter(|p| p.0 == SONA_KEY).count();
        if sona_count != 1 {
            return Err(format!(
                "guest_band 仅在本方恰好上阵 1 名娑娜时可用，当前娑娜数量为 {sona_count}"
            ));
        }
        Some(tid)
    } else {
        None
    };

    let opt_cell = |label: &Option<String>| {
        label
            .as_ref()
            .map(|s| Tile::parse(s).map(Tile::local))
            .transpose()
    };
    let copies: Vec<i32> = opts
        .copies
        .iter()
        .map(|s| Tile::parse(s).map(Tile::local))
        .collect::<Result<Vec<_>, _>>()?;
    let idol = opt_cell(&opts.idol)?;
    for &cell in copies.iter().chain(idol.iter()) {
        if !occupied_cells.insert(cell) {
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

    let opening = Selection {
        first: first_bias,
        second: second_bias,
        big_solo: opts.big_solo,
        band: &opts.band_rarities,
        ..Default::default()
    }
    .checked_with_band(pieces, gear, MODEL, opts.guest_band)
    .map_err(str::to_string)?
    .with_collab(collab.map(usize::from), MODEL)
    .map_err(str::to_string)?
    .modifiers(pieces, gear, MODEL, opts.level, spotlight)
    .map_err(str::to_string)?
    .with_true_side(pieces, gear, MODEL, true_side)
    .map_err(str::to_string)?
    .with_idol(pieces, gear, MODEL, idol)
    .map_err(str::to_string)?
    .with_copies(pieces, &copies, MODEL)
    .map_err(str::to_string)?;

    let mut sorted_copies = copies;
    sorted_copies.sort_unstable();
    let mut sorted_rarities = opts.band_rarities.clone();
    sorted_rarities.sort_unstable();

    Ok(ResolvedChoices {
        opening,
        collab,
        collab_mask,
        guest_band: opts.guest_band,
        guest_trait_id,
        mix: opts.mix,
        band_rarities: sorted_rarities,
        has_malzahar: pieces.iter().any(|p| p.0 == MALZAHAR_KEY),
        idol,
        copies: sorted_copies,
        spotlight,
        true_side,
        first_bias,
        second_bias,
    })
}

/// Synchronize preview trait membership (`groups`) with the kernel's guest band and collab masks.
pub(crate) fn apply_preview_membership(
    groups: &mut BTreeMap<u32, BTreeMap<usize, usize>>,
    pieces: &[Piece],
    resolved: &ResolvedChoices,
) {
    if let Some(tid) = resolved.guest_trait_id {
        if let Some(sona) = pieces.iter().find(|p| p.0 == SONA_KEY) {
            let level = groups.entry(tid).or_default().entry(SONA_KEY).or_default();
            *level = (*level).max(sona.1);
        }
    }
    if resolved.collab.is_some() {
        for piece in pieces {
            if (resolved.collab_mask & (1u128 << piece.0)) != 0 {
                let level = groups
                    .entry(COLLAB_TRAIT_ID)
                    .or_default()
                    .entry(piece.0)
                    .or_default();
                *level = (*level).max(piece.1);
            }
        }
    }
}

/// Attach and validate `Options.mix` inside `AugmentHistory` via the core checker.
pub(crate) fn apply_mix_to_history(
    history: &mut Option<AugmentHistory>,
    mix: Option<[u8; 4]>,
    pieces: &[Piece],
    validation_gear: &[Vec<Gear>],
    tags: &[Augment],
    choices: OpeningChoices,
) -> Result<(), String> {
    let Some(levels) = mix else {
        return Ok(());
    };
    let mut updated = history.take().unwrap_or_default();
    updated.mix = Some(levels);
    updated
        .check(pieces, validation_gear, tags, choices, MODEL)
        .map_err(|e| {
            format!(
                "大触打击乐分贝 mix={levels:?} 校验失败（需激活 ≥2 大触打击乐，单轨 0..=10 且总和不超过 10/16/18）：{e}"
            )
        })?;
    *history = Some(updated);
    Ok(())
}
