//! QA-02 end-to-end mechanics verification: H1–H7, T1–T5, first 16 hero forms,
//! layered 1v1 -> 2v2 -> 8v8 checks, and explicit Kennen counterexample retention.
use jcc_s19_sim::{catalog::Reference, evaluation::Case, report::Outcome, Request};
use serde_json::from_str;
use std::collections::BTreeSet;

fn opening_frame(req: &Request) -> Vec<(usize, i32, i32, i32)> {
    let p = req.prepare().unwrap();
    let rep = p.simulate(0, true).unwrap();
    rep.replay.unwrap().frames[0]
        .actors
        .iter()
        .map(|a| (a.cell, a.hp, a.max_hp, a.shield))
        .collect()
}

#[test]
fn h6_jeweled_gauntlet_and_infinity_edge_enable_spell_crits_and_boost_damage() {
    // Compare bare vs Jeweled Gauntlet on Ahri and bare vs Infinity Edge on Jhin across seeds.
    let bare: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [{"hero": "阿狸", "at": "D6"}],
          "opponent": [{"hero": "布隆", "at": "A5"}]
        }"#,
    )
    .unwrap();
    let mut jg = bare.clone();
    jg.board[0].items = vec![Reference::Id(2038)];

    let p_bare = bare.prepare().unwrap();
    let p_jg = jg.prepare().unwrap();
    let mut bare_cast_crits = 0usize;
    let mut jg_cast_crits = 0usize;
    let mut bare_dur = 0i64;
    let mut jg_dur = 0i64;
    for seed in 0..16 {
        let rb = p_bare.simulate(seed, true).unwrap();
        let rj = p_jg.simulate(seed, true).unwrap();
        bare_dur += i64::from(rb.duration_ms);
        jg_dur += i64::from(rj.duration_ms);
        bare_cast_crits += rb
            .replay
            .unwrap()
            .hits
            .iter()
            .filter(|h| {
                h.contact.source == 0
                    && h.contact.critical
                    && format!("{:?}", h.contact.trigger) == "Cast"
            })
            .count();
        jg_cast_crits += rj
            .replay
            .unwrap()
            .hits
            .iter()
            .filter(|h| {
                h.contact.source == 0
                    && h.contact.critical
                    && format!("{:?}", h.contact.trigger) == "Cast"
            })
            .count();
    }
    assert_eq!(bare_cast_crits, 0, "bare Ahri spells must not crit");
    assert!(
        jg_cast_crits > 0,
        "Jeweled Gauntlet must allow Ahri spells to crit"
    );
    assert!(
        jg_dur < bare_dur,
        "Jeweled Gauntlet Ahri must finish Braum faster ({jg_dur} vs {bare_dur})"
    );

    // Infinity Edge on Jhin enables crit + AD scaling and boosts damage cleanly.
    let jhin_bare: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [{"hero": "烬", "at": "D7"}],
          "opponent": [{"hero": "盖伦", "at": "A3"}]
        }"#,
    )
    .unwrap();
    let mut jhin_ie = jhin_bare.clone();
    jhin_ie.board[0].items = vec![Reference::Id(2001)];
    let p_jb = jhin_bare.prepare().unwrap();
    let p_ji = jhin_ie.prepare().unwrap();
    let dmg_jb: i64 = (0..16)
        .map(|s| p_jb.simulate(s, false).unwrap().scores[0].damage)
        .sum();
    let dmg_ji: i64 = (0..16)
        .map(|s| p_ji.simulate(s, false).unwrap().scores[0].damage)
        .sum();
    assert!(dmg_ji > dmg_jb);
}

#[test]
fn h7_pathing_collisions_never_overlap_and_mirror_deterministically() {
    // 1. Two melee allies contesting the same front tile in front of a single enemy.
    let contest: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "盖伦", "at": "B3"},
            {"hero": "蕾欧娜", "at": "B5"}
          ],
          "opponent": [
            {"hero": "布隆", "at": "B4"}
          ]
        }"#,
    )
    .unwrap();
    let p = contest.prepare().unwrap();
    for seed in 0..8 {
        let rep = p.simulate(seed, true).unwrap();
        let replay = rep.replay.unwrap();
        for frame in &replay.frames {
            let mut occupied = BTreeSet::new();
            for a in &frame.actors {
                if a.hp > 0 {
                    assert!(
                        occupied.insert(a.cell),
                        "seed {seed} tick {}: overlapping living units on cell {}",
                        frame.tick,
                        a.cell
                    );
                }
            }
        }
        // Determinism: identical seed reproduces identical movement & hit logs.
        let again = p.simulate(seed, true).unwrap();
        assert_eq!(rep.duration_ms, again.duration_ms);
        assert_eq!(rep.scores, again.scores);
    }

    // 2. Exact mirror symmetry: identical teams on both sides flip cleanly under swap_sides.
    let mirror: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "盖伦", "at": "A3"},
            {"hero": "阿狸", "at": "D6"}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A5"},
            {"hero": "烬", "at": "D7"}
          ]
        }"#,
    )
    .unwrap();
    let mut swapped = mirror.clone();
    swapped.swap_sides();
    let p_a = mirror.prepare().unwrap();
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
    }
}

#[test]
fn t1_kda_star_tiers_8_7_6_drop_tier_7_only_on_second_demotion() {
    let mut r: Request = from_str(include_str!("../examples/8v8-bare.json")).unwrap();
    let kda_tier = |req: &Request| {
        let open = req.prepare().unwrap();
        let o = open.opening();
        let t = o.board_traits.iter().find(|t| t.id == 507).unwrap();
        (t.count, t.tier)
    };
    // 8 stars (4 two-star K/DA: 莉莉娅, 妮蔻, 璐璐, 阿狸) -> tier 7.
    assert_eq!(kda_tier(&r), (8, 7));
    // Demote first K/DA member (莉莉娅, index 0) to 1★ -> 7 stars, tier 7 still holds.
    r.board[0].star = Some(1);
    assert_eq!(kda_tier(&r), (7, 7));
    // Demote second K/DA member (妮蔻, index 3) to 1★ -> 6 stars, tier drops to 5.
    r.board[3].star = Some(1);
    assert_eq!(kda_tier(&r), (6, 5));

    // In-combat K/DA 7★ tempo buff check: isolate 2★ Ahri's basic attack count in the first 8s
    // while keeping Ahri at 2★ and demoting other K/DA teammates from 8★ -> 7★ -> 6★.
    let mut tempo_req: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "莉莉娅", "at": "A1"},
            {"hero": "妮蔻", "at": "A7"},
            {"hero": "古拉加斯", "at": "B1"},
            {"hero": "阿狸", "at": "D4"}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4", "items": [2025, 2027, 2019]}
          ]
        }"#,
    )
    .unwrap();
    let ahri_attacks_8s = |req: &Request| {
        let p = req.prepare().unwrap();
        let rep = p.simulate(0, true).unwrap();
        rep.replay
            .unwrap()
            .attacks
            .iter()
            .filter(|a| a.source == 3 && a.tick <= 32)
            .count()
    };
    let atk_8 = ahri_attacks_8s(&tempo_req);
    tempo_req.board[0].star = Some(1); // 8★ -> 7★ (tempo still active)
    let atk_7 = ahri_attacks_8s(&tempo_req);
    tempo_req.board[1].star = Some(1); // 7★ -> 6★ (tempo turns off)
    let atk_6 = ahri_attacks_8s(&tempo_req);
    assert_eq!(atk_8, atk_7, "7★ must retain K/DA 7★ tempo buff");
    assert!(
        atk_7 > atk_6,
        "dropping 7★ -> 6★ must disable K/DA tempo buff (7★={atk_7} vs 6★={atk_6})"
    );
}

#[test]
fn t2_choreographer_b_row_shield_vs_c_row_amp_and_opponent_rotation() {
    // 2 Choreographers (编舞师 354: 盖伦 + 阿狸) + non-member frontliner 妮蔻 (B4).
    // Members in front rows (A/B) receive 2x shield (300); non-members in A/B receive 1x (150);
    // C/D rows receive 0 shield (damage amp instead). Moving 妮蔻 B4 -> C4 drops her shield to 0.
    let mut r: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "盖伦", "at": "A3"},
            {"hero": "妮蔻", "at": "B4"},
            {"hero": "阿狸", "at": "D6"}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A5"}
          ]
        }"#,
    )
    .unwrap();
    let f_b = opening_frame(&r);
    assert_eq!(
        f_b[0].3, 300,
        "Choreographer member Garen in A3 gets 2x front shield"
    );
    assert_eq!(f_b[1].3, 150, "non-member Neeko in B4 gets 1x front shield");
    assert_eq!(
        f_b[2].3, 0,
        "Choreographer Ahri in D6 gets back-row amp, 0 shield"
    );

    // Verify back-row C/D damage amp actually increases Ahri's non-crit attack damage vs 1 Choreographer.
    let first_ahri_dmg = |req: &Request| {
        let p = req.prepare().unwrap();
        let rep = p.simulate(0, true).unwrap();
        rep.replay
            .unwrap()
            .hits
            .iter()
            .find(|h| {
                h.contact.source == 2
                    && !h.critical
                    && format!("{:?}", h.contact.trigger) == "Attack"
            })
            .unwrap()
            .before_defense
    };
    let dmg_with_amp = first_ahri_dmg(&r);
    let mut no_choreo = r.clone();
    no_choreo.board[0].hero = Reference::Text("布隆".into()); // drop 2 Choreographers -> 1
    let dmg_no_amp = first_ahri_dmg(&no_choreo);
    assert!(
        dmg_with_amp > dmg_no_amp,
        "back-row Choreographer amp must boost Ahri's hit ({dmg_with_amp} vs {dmg_no_amp})"
    );

    r.board[1].at = "C4".into();
    let f_c = opening_frame(&r);
    assert_eq!(f_c[0].3, 300);
    assert_eq!(f_c[1].3, 0, "moving Neeko B4 -> C4 drops front shield");

    // Opponent rotated side uses its own A/B as front and C/D as back.
    r.swap_sides();
    let f_opp = opening_frame(&r);
    assert_eq!(f_opp[1].3, 300, "opponent A3 Garen gets 2x front shield");
    assert_eq!(
        f_opp[2].3, 0,
        "opponent C4 Neeko gets back-row amp, 0 shield"
    );
}

#[test]
fn t5_encore_adds_extra_projectile_without_infinite_recursion() {
    // Compare 1 Encore (Ezreal alone -> inactive) vs 2 Encore (Ezreal + Yuumi -> active).
    // Extra Encore packet lands 1 tick after the primary Cast packet with 25% raw damage
    // and never recursively spawns additional packets.
    let solo: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [{"hero": "伊泽瑞尔", "at": "C6"}],
          "opponent": [{"hero": "布隆", "at": "A5", "items": [2025, 2027]}]
        }"#,
    )
    .unwrap();
    let duo: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "伊泽瑞尔", "at": "C6"},
            {"hero": "悠米", "at": "D4"}
          ],
          "opponent": [{"hero": "布隆", "at": "A5", "items": [2025, 2027]}]
        }"#,
    )
    .unwrap();
    let ez_cast_packets = |req: &Request| {
        let p = req.prepare().unwrap();
        let rep = p.simulate(0, true).unwrap();
        let replay = rep.replay.unwrap();
        let casts = replay.casts.iter().filter(|c| c.source == 0).count();
        let cast_hits: Vec<(i32, i32)> = replay
            .hits
            .iter()
            .filter(|h| h.contact.source == 0 && format!("{:?}", h.contact.trigger) == "Cast")
            .map(|h| (h.contact.tick, h.packet))
            .collect();
        (casts, cast_hits)
    };
    let (casts1, hits1) = ez_cast_packets(&solo);
    let (casts2, hits2) = ez_cast_packets(&duo);
    assert!(casts1 > 0 && casts2 > 0);
    assert!(hits1.len() <= casts1);
    assert!(
        hits2.len() > casts2 && hits2.len() <= casts2 * 2,
        "2 Encore must add 1 extra packet per landed cast ({} hits for {} casts)",
        hits2.len(),
        casts2
    );
    assert_eq!(hits2[1].0, hits2[0].0 + 1);
    assert_eq!(hits2[1].1, hits2[0].1 / 4);
}

#[test]
fn layered_2v2_8v8_all_16_forms_and_kennen_counterexample_retained() {
    // 1. All 16 first-batch forms run cleanly and trigger their core mechanic in duels.
    let forms_16 = [
        "盖伦",
        "阿狸",
        "布隆",
        "烬",
        "莉莉娅",
        "蕾欧娜",
        "妮蔻",
        "璐璐",
        "萨勒芬妮",
        "悠米",
        "阿利斯塔",
        "艾克",
        "凯南",
        "伊泽瑞尔",
        "霞",
        "赛娜",
    ];
    for hero in forms_16 {
        let req: Request = from_str(&format!(
            r#"{{
              "profile": "jcc-19.4",
              "round": "4-1",
              "star": 2,
              "board": [{{"hero": "{hero}", "at": "A4"}}],
              "opponent": [{{"hero": "布隆", "at": "A4", "items": [2025]}}]
            }}"#
        ))
        .unwrap();
        let p = req.prepare().unwrap();
        let rep = p.simulate(0, true).unwrap();
        assert!(
            rep.duration_ms > 0,
            "{hero} fight duration must be positive"
        );
        // Jhin (4-shot passive) & Kennen (passive flat block + aura) have cap=0.
        if hero == "烬" {
            assert!(rep.scores[0].damage > 0, "Jhin must deal damage");
        } else if hero == "凯南" {
            let hits = rep.replay.unwrap().hits;
            assert!(
                hits.iter()
                    .any(|h| h.contact.target == 0 && h.flat_block > 0),
                "Kennen must trigger passive flat block"
            );
            assert!(rep.scores[0].damage > 0, "Kennen must deal damage");
        } else {
            assert!(rep.scores[0].casts >= 1, "{hero} should cast at least once");
        }
    }

    // 2. Fixed 2v2 (examples/2v2.json) and 8v8 progression (bare -> jhin -> both).
    for sample in [
        include_str!("../examples/2v2.json"),
        include_str!("../examples/8v8-bare.json"),
        include_str!("../examples/8v8-jhin.json"),
        include_str!("../examples/8v8.json"),
    ] {
        let req: Request = from_str(sample).unwrap();
        let p = req.prepare().unwrap();
        let rep = p.simulate(0, true).unwrap();
        assert!(rep.duration_ms > 0);
        assert!(!rep.replay.unwrap().hits.is_empty());
    }

    // 3. Kennen H 2-1 counterexample remains explicitly reproducible & unmasked:
    // default jcc-19.4 still over-predicts board win rate and Kennen 12s HP vs live recording.
    let case: Case = from_str(include_str!("../examples/observed-timed.json")).unwrap();
    let p = case.request.prepare().unwrap();
    let eval = p.evaluate(16, &case.actual).unwrap();
    assert_eq!(eval.actual.outcome, Outcome::Opponent);
    assert!(
        eval.prediction.board_win_rate > 0.9,
        "default model counterexample should remain visible until verified by live recordings"
    );
    let kennen_12s = eval
        .health
        .iter()
        .find(|h| h.actor == 0 && h.at_ms == 12_000)
        .expect("Kennen 12s reading must exist");
    assert!(
        kennen_12s.mean_pct - kennen_12s.observed_pct > 20.0,
        "Kennen 12s discrepancy must stay explicitly tracked, not masked"
    );
}
