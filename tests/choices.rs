//! IN-04 integration tests: 40 collaborations, 5 Sona guest bands, Illbeats decibel mix,
//! Malzahar band rarities, preview/kernel trait parity, deduplication, swap_sides & legacy checks.
use jcc_s19_sim::{report::Outcome, Request};
use s19sim::combat::Band;
use serde_json::from_str;

#[test]
fn collab_zero_differs_from_omitted_supports_0_to_39_and_rejects_40() {
    let mut r: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "塔里克", "at": "A3"},
            {"hero": "卡蜜尔", "at": "A6"},
            {"hero": "伊泽瑞尔", "at": "D4"}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4"},
            {"hero": "古拉加斯", "at": "A5"},
            {"hero": "韦鲁斯", "at": "D3"}
          ]
        }"#,
    )
    .unwrap();

    // Omitted: no 合奏 (355) trait active.
    let preview_none = r.preview().unwrap();
    assert!(!preview_none[0].traits.iter().any(|t| t.id == 355));
    let p_none = r.prepare().unwrap();
    assert!(!p_none
        .opening()
        .assumptions
        .iter()
        .any(|s| s.contains("合奏组合")));

    // Explicit collab = 0 activates 合奏 (355) count=3, tier=3 in BOTH preview and opening!
    r.collab = Some(0);
    let preview_0 = r.preview().unwrap();
    let collab_preview = preview_0[0]
        .traits
        .iter()
        .find(|t| t.id == 355)
        .expect("collab=0 must appear in preview traits");
    assert_eq!((collab_preview.count, collab_preview.tier), (3, 3));

    let p_0 = r.prepare().unwrap();
    let open_0 = p_0.opening();
    assert_eq!(open_0.request.collab, Some(0));
    let collab_open = open_0
        .board_traits
        .iter()
        .find(|t| t.id == 355)
        .expect("collab=0 must appear in opening traits");
    assert_eq!((collab_open.count, collab_open.tier), (3, 3));
    assert!(open_0
        .assumptions
        .iter()
        .any(|s| s.contains("合奏组合") && s.contains("尚未经国服实战录像")));

    // All 40 indices 0..=39 are accepted; 40 is rejected in both preview and prepare.
    for idx in 0..40u8 {
        r.collab = Some(idx);
        r.preview().unwrap();
    }
    r.collab = Some(40);
    assert!(r.preview().is_err());
    assert!(r.prepare().is_err());

    // Duplicate copies of the same collaborator do NOT double-count toward 合奏 (355).
    let dup: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "collab": 0,
          "board": [
            {"hero": "塔里克", "at": "A3"},
            {"hero": "塔里克", "at": "A4"},
            {"hero": "卡蜜尔", "at": "A6"}
          ],
          "opponent": [{"hero": "布隆", "at": "A4"}]
        }"#,
    )
    .unwrap();
    let dup_trait = dup.preview().unwrap()[0]
        .traits
        .iter()
        .find(|t| t.id == 355)
        .unwrap()
        .count;
    assert_eq!(dup_trait, 2, "duplicate Taric must count once in collab");
}

#[test]
fn sona_guest_band_syncs_preview_emblem_dedup_and_rejects_absent_or_duplicate_sona() {
    // Missing Sona -> rejected.
    let mut no_sona: Request = from_str(include_str!("../examples/duel.json")).unwrap();
    no_sona.board_options.guest_band = Some(Band::Kda);
    assert!(no_sona.preview().is_err());
    assert!(no_sona.prepare().is_err());

    // Two Sonas -> rejected.
    let two_sonas: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board_options": {"guest_band": "kda"},
          "board": [
            {"hero": "娑娜", "at": "D1"},
            {"hero": "娑娜", "at": "D7"}
          ],
          "opponent": [{"hero": "布隆", "at": "A4"}]
        }"#,
    )
    .unwrap();
    assert!(two_sonas.prepare().is_err());

    // Band::Unselected constructed in Rust -> rejected.
    let mut unselected: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [{"hero": "娑娜", "at": "D4"}],
          "opponent": [{"hero": "布隆", "at": "A4"}]
        }"#,
    )
    .unwrap();
    unselected.board_options.guest_band = Some(Band::Unselected);
    assert!(unselected.prepare().is_err());

    // All 5 guest bands work and show exact trait counts in preview & opening.
    for (band, expected_tid, expected_count) in [
        (Band::IonicSpark, 513u32, 1usize),
        (Band::Pentakill, 509, 1),
        (Band::Heartsteel, 504, 1),
        (Band::TrueDamage, 512, 1),
        (Band::Kda, 507, 2), // K/DA counts by star (2-star Sona = 2)
    ] {
        let mut r = unselected.clone();
        r.board_options.guest_band = Some(band);
        let prev = r.preview().unwrap();
        let tr = prev[0]
            .traits
            .iter()
            .find(|t| t.id == expected_tid)
            .unwrap_or_else(|| panic!("missing preview trait {expected_tid} for {band:?}"));
        assert_eq!(tr.count, expected_count);
        r.prepare().unwrap().simulate(0, false).unwrap();
    }

    // Emblem deduplication: Sona wearing K/DA emblem + guest_band = kda still counts Sona ONCE!
    let mut dedup = unselected.clone();
    dedup.board[0].items = vec![jcc_s19_sim::catalog::Reference::Text("K/DA纹章".into())];
    dedup.board_options.guest_band = Some(Band::Kda);
    let kda_count = dedup.preview().unwrap()[0]
        .traits
        .iter()
        .find(|t| t.id == 507)
        .unwrap()
        .count;
    assert_eq!(
        kda_count, 2,
        "Sona with K/DA emblem + K/DA guest_band must not double-count"
    );
}

#[test]
fn decibel_mix_and_band_rarities_validate_ranges_and_change_combat() {
    // Mix requires >= 2 Illbeats (大触打击乐, e.g. 俄洛伊 + 布隆).
    let mut r: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "俄洛伊", "at": "A4"},
            {"hero": "布隆", "at": "A3"}
          ],
          "opponent": [
            {"hero": "盖伦", "at": "A4"},
            {"hero": "霞", "at": "D4"}
          ]
        }"#,
    )
    .unwrap();
    // Default (None) balances to [10, 0, 0, 0] (track 0 = +16% HP -> 1983);
    // custom [0, 0, 0, 10] shifts all 10 dB off the HP track -> base 1710 HP!
    let hp_default = {
        let p = r.prepare().unwrap();
        p.simulate(0, true).unwrap().replay.unwrap().frames[0].actors[0].max_hp
    };
    r.board_options.mix = Some([10, 0, 0, 0]);
    let hp_track0 = {
        let p = r.prepare().unwrap();
        p.simulate(0, true).unwrap().replay.unwrap().frames[0].actors[0].max_hp
    };
    assert_eq!(hp_track0, hp_default);
    r.board_options.mix = Some([0, 0, 0, 10]);
    let (hp_track3, mix_assumptions) = {
        let p = r.prepare().unwrap();
        let assumptions = p.opening().assumptions;
        let hp = p.simulate(0, true).unwrap().replay.unwrap().frames[0].actors[0].max_hp;
        (hp, assumptions)
    };
    assert!(
        hp_default > hp_track3,
        "default track-0 HP ({hp_default}) must exceed track-3 HP ({hp_track3})"
    );
    // A mix-only request must NOT spuriously emit the augment-history assumption.
    assert!(
        !mix_assumptions.iter().any(|s| s.contains("强化历史计数")),
        "mix-only request should not emit augment history assumption: {mix_assumptions:?}"
    );

    // Over-budget sum (>10 for 2 Illbeats) or track >10 rejected.
    r.board_options.mix = Some([6, 5, 0, 0]);
    assert!(r.prepare().is_err());
    r.board_options.mix = Some([11, 0, 0, 0]);
    assert!(r.prepare().is_err());

    // Passing mix with <2 Illbeats (even [0,0,0,0]) is rejected.
    let mut one_illbeat = r.clone();
    one_illbeat.board.pop();
    one_illbeat.board_options.mix = Some([0, 0, 0, 0]);
    assert!(one_illbeat.prepare().is_err());

    // Malzahar band_rarities: distinct 1..=5 accepted, duplicates / out-of-range rejected.
    let mut malz: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [{"hero": "玛尔扎哈", "at": "D4"}],
          "opponent": [{"hero": "布隆", "at": "A4"}]
        }"#,
    )
    .unwrap();
    let dmg_0 = malz.prepare().unwrap().simulate(0, false).unwrap().scores[0].damage;
    malz.board_options.band_rarities = vec![1, 2, 3, 4, 5];
    let p_malz = malz.prepare().unwrap();
    assert!(!p_malz
        .opening()
        .assumptions
        .iter()
        .any(|s| s.contains("未上阵玛尔扎哈")));
    let dmg_5 = p_malz.simulate(0, false).unwrap().scores[0].damage;
    assert_ne!(dmg_0, dmg_5);

    malz.board_options.band_rarities = vec![1, 1];
    assert!(malz.prepare().is_err());
    malz.board_options.band_rarities = vec![0];
    assert!(malz.prepare().is_err());
    malz.board_options.band_rarities = vec![6];
    assert!(malz.prepare().is_err());

    // Without Malzahar, band_rarities is accepted with explicit non-active assumption note.
    let mut no_malz: Request = from_str(include_str!("../examples/duel.json")).unwrap();
    no_malz.board_options.band_rarities = vec![1, 2];
    let p_nm = no_malz.prepare().unwrap();
    assert!(p_nm
        .opening()
        .assumptions
        .iter()
        .any(|s| s.contains("未上阵玛尔扎哈")));
}

#[test]
fn swap_sides_and_thief_gloves_remain_symmetric_with_collab_guest_band_and_mix() {
    let req: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "collab": 0,
          "board_options": {
            "guest_band": "kda",
            "mix": [0, 0, 0, 10]
          },
          "opponent_options": {
            "guest_band": "pentakill"
          },
          "board": [
            {"hero": "俄洛伊", "at": "A4", "items": ["秘法手套"]},
            {"hero": "布隆", "at": "A3"},
            {"hero": "娑娜", "at": "D4"}
          ],
          "opponent": [
            {"hero": "塔里克", "at": "A3"},
            {"hero": "卡蜜尔", "at": "A6"},
            {"hero": "娑娜", "at": "D4", "items": ["秘法手套"]}
          ]
        }"#,
    )
    .unwrap();

    let mut swapped = req.clone();
    swapped.swap_sides();
    assert_eq!(swapped.collab, Some(0));
    assert_eq!(swapped.board_options.guest_band, Some(Band::Pentakill));
    assert_eq!(swapped.opponent_options.guest_band, Some(Band::Kda));
    assert_eq!(swapped.opponent_options.mix, Some([0, 0, 0, 10]));

    let p_a = req.prepare().unwrap();
    let p_b = swapped.prepare().unwrap();
    for seed in 0..8 {
        let a = p_a.simulate(seed, false).unwrap();
        let b = p_b.simulate(seed, false).unwrap();
        let flipped = match a.outcome {
            Outcome::Board => Outcome::Opponent,
            Outcome::Opponent => Outcome::Board,
            other => other,
        };
        assert_eq!(b.outcome, flipped, "seed {seed}");
        assert_eq!(a.duration_ms, b.duration_ms, "seed {seed}");
        assert_eq!(a.scores[0].hp, b.scores[3].hp, "seed {seed}");
        assert_eq!(a.scores[1].hp, b.scores[4].hp, "seed {seed}");
        assert_eq!(a.scores[2].hp, b.scores[5].hp, "seed {seed}");
    }

    // Legacy request omits collab/guest_band/mix/band_rarities cleanly.
    let legacy: Request = from_str(include_str!("../examples/duel.json")).unwrap();
    let v = serde_json::to_value(&legacy).unwrap();
    assert!(v.get("collab").is_none());
    assert!(v["board_options"].get("guest_band").is_none());
    assert!(v["board_options"].get("mix").is_none());
    assert!(v["board_options"].get("band_rarities").is_none());

    // Mirrored Thief's Gloves boards must not perturb RNG on equivalent mix or inert band_rarities.
    let mut mirror_mix: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "俄洛伊", "at": "A4", "items": ["秘法手套"]},
            {"hero": "布隆", "at": "A3"}
          ],
          "opponent": [
            {"hero": "俄洛伊", "at": "A4", "items": ["秘法手套"]},
            {"hero": "布隆", "at": "A3"}
          ]
        }"#,
    )
    .unwrap();
    let p_none = mirror_mix.prepare().unwrap();
    mirror_mix.board_options.mix = Some([10, 0, 0, 0]);
    mirror_mix.board_options.band_rarities = vec![1, 2]; // inert without Malzahar
    let p_equiv = mirror_mix.prepare().unwrap();
    for seed in 0..8 {
        let a = p_none.simulate(seed, false).unwrap();
        let b = p_equiv.simulate(seed, false).unwrap();
        assert_eq!(a.outcome, b.outcome, "equiv mix/inert rarities seed {seed}");
        assert_eq!(
            a.duration_ms, b.duration_ms,
            "equiv mix/inert rarities seed {seed}"
        );
        assert_eq!(a.scores, b.scores, "equiv mix/inert rarities seed {seed}");
    }
}
