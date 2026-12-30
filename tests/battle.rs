use jcc_s19_sim::{
    board::{Side, CELLS},
    catalog::{Reference, CATALOG},
    Request, Ruleset,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn req(s: &str) -> Request {
    serde_json::from_str(s).unwrap()
}
fn duel() -> Request {
    req(include_str!("../examples/duel.json"))
}
fn valid(v: Value) -> bool {
    serde_json::from_value::<Request>(v).is_ok_and(|r| r.prepare().is_ok())
}

#[test]
fn strict_input_rejects_silent_fallbacks() {
    for field in [
        json!({"board":[]}),
        json!({"board":[{"hero":"亚索","at":"A8"}]}),
        json!({"board":[{"hero":"亚索","at":"D1"},{"hero":"盖伦","at":"d1"}]}),
        json!({"board":[{"hero":"阿卡丽","at":"A1"}]}),
        json!({"board":[{"hero":"无此棋子","at":"A4"}]}),
        json!({"board":[{"hero":"亚索","at":"A1","star":5}]}),
        json!({"board":[{"hero":"亚索","at":"A1","items":[41911]}]}),
        json!({"board":[{"hero":4567,"at":"A1","items":[2001,2038,1003,2006]}]}),
        json!({"board":[{"hero":4567,"at":"A1","items":[12345]}]}),
        json!({"board":[{"hero":4567,"at":"A1","items":[2001,2059]}]}),
        json!({"round":"4-4"}),
        json!({"star":0}),
        json!({"seed":-1}),
        json!({"through_width_permille":0}),
        json!({"augments":["ascension","ascension"]}),
        json!({"opponent_options":{"true_side":"B"}}),
        json!({"opponent_options":{"instruments":["A5"]}}),
        json!({"mode":"unknown"}),
        json!({"profile":"unknown"}),
    ] {
        let mut v = serde_json::to_value(duel()).unwrap();
        for (k, val) in field.as_object().unwrap() {
            v[k] = val.clone();
        }
        assert!(!valid(v), "unexpectedly accepted {field}");
    }
}

#[test]
fn multiple_forms_use_ids_and_chinese_names_resolve_when_unique() {
    assert!(CATALOG.hero(&Reference::Text("阿卡丽".into())).is_err());
    let mut r = duel();
    r.board[0].hero = Reference::Id(5550);
    r.opponent[0].hero = Reference::Text("5551".into());
    let p = r.prepare().unwrap();
    let o = p.opening();
    assert_eq!((o.board[0].key, o.opponent[0].key), (71, 72));
    assert!(o.board_traits.iter().any(|v| v.id == 507));
    assert!(o.opponent_traits.iter().any(|v| v.id == 512));
}

#[test]
fn membership_and_equipment_mapping_cover_the_pinned_catalog() {
    assert_eq!(
        (
            CATALOG.heroes.len(),
            CATALOG.items.len(),
            CATALOG.traits.len()
        ),
        (94, 99, 49)
    );
    let mut ids = BTreeSet::new();
    for (key, h) in CATALOG.heroes.iter().enumerate() {
        assert_eq!(h.key, key);
        assert!(ids.insert(h.id));
        let mask = CATALOG
            .traits
            .iter()
            .filter(|t| h.traits.contains(&t.id))
            .filter_map(|t| t.group)
            .fold(0u32, |n, bit| n | (1 << bit));
        assert_eq!(Ruleset::Tft.units()[key].groups, mask, "{}", h.name);
    }
    let mut tags = BTreeSet::new();
    for item in &CATALOG.items {
        assert!(tags.insert(item.tag));
        let t = item.trait_id.map(|id| {
            CATALOG
                .traits
                .iter()
                .find(|t| t.id == id)
                .unwrap()
                .group
                .unwrap()
        });
        assert_eq!(item.tag.group(), t, "{}", item.name);
    }
}

#[test]
fn all_forms_and_three_stars_run_through_the_reporter() {
    for h in &CATALOG.heroes {
        for star in 1..=3 {
            let mut r = duel();
            r.board[0].hero = Reference::Id(h.id);
            r.board[0].star = Some(star);
            let p = r.prepare().unwrap();
            let report = p
                .simulate(17, true)
                .unwrap_or_else(|e| panic!("{} {star}: {e}", h.name));
            let replay = report.replay.unwrap();
            assert_eq!(report.scores.len(), 2 + report.summons.len());
            assert!(replay
                .frames
                .iter()
                .flat_map(|f| &f.actors)
                .all(|a| a.cell < CELLS));
            assert_eq!(replay.frames[0].actors[0].cell, 31);
            assert!(replay.frames[0].actors[0].hp > 0);
        }
    }
}

#[test]
fn every_item_can_be_applied_to_a_compatible_holder() {
    for item in &CATALOG.items {
        let h = CATALOG
            .heroes
            .iter()
            .find(|h| !item.trait_id.is_some_and(|i| h.traits.contains(&i)))
            .unwrap();
        let mut r = duel();
        r.board[0].hero = Reference::Id(h.id);
        r.board[0].items = vec![Reference::Id(item.id)];
        let p = r.prepare().unwrap_or_else(|e| panic!("{} {e}", item.name));
        let out = p.simulate(2, false).unwrap();
        assert_eq!(out.opening.board[0].items, [item.id]);
    }
}

#[test]
fn traits_deduplicate_copies_and_use_highest_stars_for_kda() {
    let r = req(
        r#"{"board":[{"hero":"阿狸","at":"A1","star":1},{"hero":"阿狸","at":"A2","star":3},
        {"hero":"盖伦","at":"D3","star":2,"items":["K/DA纹章"]}],"opponent":[{"hero":"烬","at":"D7"}]}"#,
    );
    let p = r.prepare().unwrap();
    let o = p.opening();
    let trait_stat = o.board_traits.iter().find(|v| v.id == 507).unwrap();
    assert_eq!((trait_stat.count, trait_stat.tier), (5, 5));
    assert_eq!(o.board.len(), 3);
    assert_eq!(o.opponent[0].cell, 0);
    let q = req(include_str!("../examples/8v8.json")).prepare().unwrap();
    let get = |id| {
        q.opening()
            .board_traits
            .iter()
            .find(|v| v.id == id)
            .map(|v| (v.count, v.tier))
    };
    assert_eq!(get(507), Some((8, 7)));
    assert_eq!(get(354), Some((3, 3)));
    assert_eq!(get(353), Some((2, 2)));
}

#[test]
fn display_and_impact_and_shield_remain_distinct() {
    let p = duel().prepare().unwrap();
    let report = p.simulate(0, true).unwrap();
    let replay = report.replay.unwrap();
    assert_eq!(replay.frames.len(), 76);
    assert_eq!(report.duration_ms, 18750);
    assert_eq!(report.scores[0].first_cast_ms, Some(2750));
    assert_eq!(
        (
            report.scores[0].hp_damage,
            report.scores[0].shield_damage,
            report.scores[0].damage
        ),
        (1980, 523, 2503)
    );
    let hit = replay
        .hits
        .iter()
        .find(|h| h.contact.tick == 40 && h.contact.source == 0)
        .unwrap()
        .contact;
    assert_eq!((hit.displayed, hit.absorbed, hit.hp_lost), (400, 400, 0));
    assert!(replay
        .stuns
        .iter()
        .any(|s| s.source == 0 && s.target == 1 && s.tick == 40 && s.until_tick == 42));
    assert_eq!(replay.frames[42].actors[1].hp, 993);
    assert!(replay.frames[39..=42]
        .iter()
        .all(|f| f.actors[0].cell == 32));
}

#[test]
fn line_width_threshold_changes_hits_without_changing_the_landing() {
    for (width, hits) in [(800, 1), (1000, 1), (1250, 1), (1732, 1), (1733, 2)] {
        let mut r = req(include_str!("../examples/line.json"));
        r.through_width_permille = width;
        let plan = r.prepare().unwrap();
        let log = plan.simulate(0, true).unwrap().replay.unwrap();
        let first = log.movements.first().unwrap();
        assert_eq!((first.tick, first.from, first.to), (12, 31, 32));
        assert_eq!(
            log.hits
                .iter()
                .filter(|h| h.contact.tick == 12 && h.contact.source == 0)
                .count(),
            hits
        );
    }
}

#[test]
fn swapping_teams_preserves_attachments_and_choices() {
    let mut r = req(include_str!("../examples/8v8.json"));
    let before = serde_json::to_value(&r).unwrap();
    r.swap_sides();
    let plan = r.prepare().unwrap();
    let o = plan.opening();
    assert_eq!(
        (o.board[7].side, o.board[7].cell, o.board[7].items[0]),
        (Side::Board, 55, 2001)
    );
    assert_eq!(o.opponent[7].items[0], 2038);
    r.swap_sides();
    assert_eq!(before, serde_json::to_value(r).unwrap());
}

#[test]
fn profile_comparison_does_not_leak_into_other_runs() {
    let run = |profile| {
        let mut r = req(include_str!("../examples/2v2.json"));
        r.profile = profile;
        let p = r.prepare().unwrap();
        let data = p.simulate(0, true).unwrap();
        let frames = &data.replay.as_ref().unwrap().frames;
        (
            frames[0].actors[3].max_hp,
            serde_json::to_vec(&data).unwrap(),
        )
    };
    let (a, b) = std::thread::scope(|scope| {
        let a = scope.spawn(|| run(Ruleset::Jcc));
        let b = scope.spawn(|| run(Ruleset::Tft));
        (a.join().unwrap(), b.join().unwrap())
    });
    assert_eq!((a.0, b.0), (1448, 1447));
    assert_eq!(a, run(Ruleset::Jcc));
    assert_eq!(b, run(Ruleset::Tft));
}

#[test]
fn paired_batches_use_matching_seeds_and_reject_wraparound() {
    let mut r = req(include_str!("../examples/2v2.json"));
    let a = r.prepare().unwrap();
    let same = a.compare(&a, 12).unwrap();
    assert_eq!(same.first_outcome_change_seed, None);
    assert_eq!(same.before.totals, same.after.totals);
    assert_eq!(same.transitions.iter().flatten().sum::<u32>(), 12);
    assert!(a.sample(0).is_err());
    r.seed = u32::MAX;
    let b = r.prepare().unwrap();
    assert!(b.sample(1).is_ok());
    assert!(b.sample(2).is_err());
    assert!(a.compare(&b, 2).is_err());
}
