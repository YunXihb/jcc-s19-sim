use jcc_s19_sim::{evaluation::Case, report::Replay, timed, Request};
use serde_json::{json, Value};

fn recorded() -> Request {
    serde_json::from_str::<Case>(include_str!("../examples/observed-timed.json"))
        .unwrap()
        .request
}

fn bow_only() -> Request {
    let mut request = recorded();
    request.board[0].timed_items.clear();
    request
}

fn edited(gear: Value, changes: Value) -> Request {
    let mut request = serde_json::to_value(bow_only()).unwrap();
    request["board"][1]["items"] = gear;
    request["board"][1]["timed_items"] = changes;
    serde_json::from_value(request).unwrap()
}

fn replay(r: &Request) -> Replay {
    r.prepare()
        .unwrap()
        .simulate(r.seed, true)
        .unwrap()
        .replay
        .unwrap()
}

#[test]
fn recording_has_two_separate_holders_at_different_times() {
    let both = replay(&recorded());
    assert_eq!(
        both.equipment
            .iter()
            .map(|e| (e.tick, e.actor, e.item))
            .collect::<Vec<_>>(),
        [(6, 1, 1002), (50, 0, 1006)]
    );
    let first = replay(&bow_only());
    assert_eq!(
        serde_json::to_value(&first.frames[..50]).unwrap(),
        serde_json::to_value(&both.frames[..50]).unwrap()
    );
}

#[test]
fn timed_items_belong_to_actors_across_preview_moves_and_inversion() {
    let mut r = recorded();
    let preview = r.preview().unwrap();
    let owner = &preview[0].members[1];
    assert!(owner.items.is_empty());
    assert_eq!(owner.timed_items[0].item, 1002);
    assert_eq!(owner.timed_items[0].at_ms, 1500);
    r.board[1].at = "B3".into();
    let evt = &replay(&r).equipment[0];
    assert_eq!(
        (evt.tick, evt.actor, evt.item, evt.replaces),
        (6, 1, 1002, None)
    );
    r.swap_sides();
    let preview = r.preview().unwrap();
    assert_eq!(preview[1].members[1].actor, 4);
    let evt = &replay(&r).equipment[0];
    assert_eq!((evt.tick, evt.actor, evt.item), (6, 4, 1002));
}

#[test]
fn schedules_round_up_and_cannot_affect_earlier_frames() {
    let mut r = bow_only();
    let no_item = edited(json!([]), json!([]));
    let bare = replay(&no_item);
    assert!(bare.equipment.is_empty());
    for (ms, tick) in [(1, 1), (249, 1), (250, 1), (1500, 6), (1501, 7), (1750, 7)] {
        r.board[1].timed_items[0].at_ms = ms;
        let frames = replay(&r);
        assert_eq!(frames.equipment.len(), 1);
        assert_eq!(frames.equipment[0].tick, tick);
        let n = tick as usize;
        assert_eq!(
            serde_json::to_value(&frames.frames[..n]).unwrap(),
            serde_json::to_value(&bare.frames[..n]).unwrap()
        );
    }
    // A delayed bow changes attack timing but never consumes an extra slot at deployment.
    assert_ne!(
        serde_json::to_value(replay(&r).attacks).unwrap(),
        serde_json::to_value(bare.attacks).unwrap()
    );
}

#[test]
fn components_are_consumed_once_and_health_is_not_double_counted() {
    let r = edited(
        json!([]),
        json!([
            {"at_ms":1,"item":1007},
            {"at_ms":251,"item":"莫雷洛秘典","replaces":"巨人腰带"},
            {"at_ms":270,"item":1004},
            {"at_ms":750,"item":2025,"replaces":1004}
        ]),
    );
    let a = replay(&r);
    assert_eq!(
        a.equipment
            .iter()
            .map(|e| (e.tick, e.item, e.replaces))
            .collect::<Vec<_>>(),
        [
            (1, 1007, None),
            (2, 2020, Some(1007)),
            (2, 1004, None),
            (3, 2025, Some(1004))
        ]
    );
    let base = a.frames[0].actors[1].max_hp;
    for (t, bonus) in [0, 150, 150, 450].into_iter().enumerate() {
        let holder = &a.frames[t].actors[1];
        assert_eq!((holder.hp, holder.max_hp), (base + bonus, base + bonus));
    }
    let replacing = edited(
        json!([1003]),
        json!([{"at_ms":250,"item":2020,"replaces":1003}]),
    );
    assert_eq!(replay(&replacing).frames[1].actors[1].max_hp, base + 150);
}

#[test]
fn every_selectable_recipe_matches_the_recorded_catalog_and_runs() {
    let choices = timed::choices();
    assert_eq!(choices.len(), 11);
    for c in choices {
        let expected: &[u32] = match c.item {
            1001..=1007 | 1009 => &[],
            2020 => &[1003, 1007],
            2025 => &[1004, 1007],
            41912 => &[1003],
            _ => panic!("unexpected item {}", c.item),
        };
        assert_eq!(c.parts, expected);
        let r = edited(json!([]), json!([{"at_ms":1,"item":c.item}]));
        assert_eq!(replay(&r).equipment[0].item, c.item);
        for part in c.parts {
            let r = edited(
                json!([part]),
                json!([{"at_ms":1,"item":c.item,"replaces":part}]),
            );
            assert_eq!(replay(&r).equipment[0].replaces, Some(part));
        }
    }
}

#[test]
fn invalid_changes_fail_preview_as_well_as_simulation() {
    for (items, steps) in [
        (json!([]), json!([{"at_ms":0,"item":1001}])),
        (json!([]), json!([{"at_ms":45001,"item":1001}])),
        (
            json!([]),
            json!([{"at_ms":2,"item":2025},{"at_ms":1,"item":1002}]),
        ),
        (json!([]), json!([{"at_ms":1000,"item":"不存在"}])),
        (json!([]), json!([{"at_ms":1000,"item":2044}])),
        (json!([2044]), json!([{"at_ms":1000,"item":1002}])),
        (json!([2092]), json!([{"at_ms":1000,"item":1002}])),
        (json!([1001]), json!([{"at_ms":1000,"item":1002}])),
        (json!([41912]), json!([{"at_ms":1000,"item":41912}])),
        (
            json!([1002]),
            json!([{"at_ms":1000,"item":2020,"replaces":1002}]),
        ),
        (
            json!([]),
            json!([{"at_ms":1000,"item":2020,"replaces":1003}]),
        ),
        (
            json!([2020, 2025, 41912]),
            json!([{"at_ms":1000,"item":1001}]),
        ),
    ] {
        let r = edited(items, steps);
        assert!(r.preview().is_err() && r.prepare().is_err(), "{r:?}");
    }
    let mut native = edited(json!([]), json!([{"at_ms":1,"item":41912}]));
    native.board[1].hero = native.opponent[1].hero.clone(); // 吉格斯
    assert!(native.preview().is_err());
}

#[test]
fn a_dead_holder_or_finished_round_never_logs_the_future() {
    let mut r = bow_only();
    r.board[1].timed_items[0].at_ms = 45000;
    r.opponent[2].timed_items = r.board[1].timed_items.clone();
    r.opponent[2].timed_items[0].at_ms = 20000;
    let late = replay(&r);
    assert!(late.frames.len() > 80 && late.frames.len() < 181);
    assert_eq!(late.frames[79].actors[4].hp, 0);
    assert!(late.equipment.is_empty());
    let plain = replay(&edited(json!([]), json!([])));
    assert_eq!(
        serde_json::to_value(late).unwrap(),
        serde_json::to_value(plain).unwrap()
    );
}

#[test]
fn timed_damage_statistics_match_full_replay_even_with_thief_elsewhere() {
    for thief in [false, true] {
        let mut r = bow_only();
        if thief {
            r.board[0].items = serde_json::from_value(json!([2044])).unwrap();
        }
        let p = r.prepare().unwrap();
        let batch = p.sample(16).unwrap();
        let mut damage = vec![0_u64; 5];
        let mut ms = 0;
        for seed in r.seed..r.seed + 16 {
            let report = p.simulate(seed, true).unwrap();
            assert_eq!(report.replay.as_ref().unwrap().equipment.len(), 1);
            assert_eq!(report.scores, p.simulate(seed, false).unwrap().scores);
            for (total, s) in damage.iter_mut().zip(&report.scores) {
                *total += s.damage as u64;
            }
            ms += report.duration_ms as u64;
        }
        assert_eq!(batch.totals.damage_by_actor, damage);
        assert_eq!(batch.totals.duration_ms, ms);
    }
}
