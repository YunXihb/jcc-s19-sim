//! Public API acceptance scenarios. IDs are shared with docs/验证用例.md.
use jcc_s19_sim::{catalog::Reference, Request, Ruleset};
use serde_json::{from_str, from_value, to_value, to_vec};
use std::collections::BTreeSet;

const STANDARD: &str = include_str!("../examples/8v8.json");
const JHIN: &str = include_str!("../examples/8v8-jhin.json");

#[test]
fn e4_repeated_opening_replays_every_event_and_seeds_change_real_hits() {
    for profile in [Ruleset::Jcc, Ruleset::Tft] {
        let mut request: Request = from_str(STANDARD).unwrap();
        request.profile = profile;
        let replay = |seed| {
            let mut copy = request.clone();
            copy.seed = seed;
            let plan = copy.prepare().unwrap();
            let result = plan.simulate(seed, true).unwrap();
            to_vec(&result.replay.unwrap()).unwrap()
        };
        let first = replay(0);
        for n in 1..10 {
            assert!(replay(0) == first, "{profile:?} repetition {n}");
        }
        // Observe damage events rather than comparing reports that echo the seed.
        let crits = (0..12)
            .map(|seed| {
                let p = request.prepare().unwrap();
                let r = p.simulate(seed, true).unwrap();
                r.replay
                    .unwrap()
                    .hits
                    .iter()
                    .filter(|h| h.contact.critical)
                    .count()
            })
            .collect::<BTreeSet<_>>();
        assert!(crits.len() > 1, "no critical variation under {profile:?}");
    }
}

#[test]
fn e5_equipment_comparison_changes_only_one_input_and_preserves_actors() {
    let before: Request = from_str(JHIN).unwrap();
    let after: Request = from_str(STANDARD).unwrap();
    let mut edited = before.clone();
    edited.board[7]
        .items
        .push(Reference::Text("珠光护手".into()));
    assert_eq!(to_value(&edited).unwrap(), to_value(&after).unwrap());
    for reversed in [false, true] {
        let mut a = before.clone();
        let mut b = after.clone();
        if reversed {
            a.swap_sides();
            b.swap_sides();
        }
        let pa = a.prepare().unwrap();
        let pb = b.prepare().unwrap();
        let oa = pa.opening();
        let ob = pb.opening();
        let mut changes = 0;
        for (x, y) in oa
            .board
            .iter()
            .chain(oa.opponent)
            .zip(ob.board.iter().chain(ob.opponent))
        {
            assert_eq!(
                (x.actor, x.id, x.cell, x.star),
                (y.actor, y.id, y.cell, y.star)
            );
            if x.items != y.items {
                changes += 1;
                assert_eq!((x.name, x.at.as_str()), ("阿狸", "D6"));
                assert!(x.items.is_empty());
                assert_eq!(y.items, [2038]);
            }
        }
        assert_eq!(changes, 1);
    }
}

#[test]
fn t1_kda_crosses_seven_only_after_the_second_rank_change() {
    let mut req: Request = from_str(STANDARD).unwrap();
    for (expected, tier) in [(8, 7), (7, 7), (6, 5)] {
        if expected == 7 {
            req.board[0].star = Some(1);
        }
        if expected == 6 {
            req.board[2].star = Some(1);
        }
        let mut r = req.clone();
        for reversed in [false, true] {
            if reversed {
                r.swap_sides();
            }
            let draft = r.preview().unwrap();
            let p = r.prepare().unwrap();
            let opening = p.opening();
            let deployed = if reversed {
                opening.opponent_traits
            } else {
                opening.board_traits
            };
            for groups in [&draft[usize::from(reversed)].traits[..], deployed] {
                let kda = groups.iter().find(|g| g.id == 507).unwrap();
                assert!(kda.count_by_stars);
                assert_eq!((kda.count, kda.tier), (expected, tier));
            }
        }
    }
}

#[test]
fn h5_each_packet_balances_including_delayed_and_redirected_damage() {
    let mut transferred_seen = false;
    let mut deferred_seen = false;
    let mut absorbed_seen = false;
    let mut overkill_seen = false;
    for seed in 0..8 {
        let mut r: Request = from_str(STANDARD).unwrap();
        if seed % 2 == 0 {
            // Pair the frontliner with a living backline receiver for actual transfers.
            r.board[1].hero = Reference::Id(4561);
            r.board[6].hero = Reference::Id(5561);
        }
        r.board[1].items.push(Reference::Id(6054));
        let p = r.prepare().unwrap();
        let battle = p.simulate(seed, true).unwrap();
        let hits = battle.replay.unwrap().hits;
        let mut dealt = vec![0i64; battle.scores.len()];
        let mut taken = vec![0i64; battle.scores.len()];
        for h in hits {
            let c = &h.contact;
            assert_eq!(
                h.after_defense,
                c.absorbed + c.hp_lost + c.overkill + h.deferred + h.transferred,
                "seed {seed}, tick {}, {} to {}",
                c.tick,
                c.source,
                c.target
            );
            let amount = i64::from(c.absorbed + c.hp_lost);
            dealt[c.source] += amount;
            taken[c.target] += amount;
            absorbed_seen |= c.absorbed > 0;
            overkill_seen |= c.overkill > 0;
            transferred_seen |= h.transferred > 0;
            deferred_seen |= h.deferred > 0;
        }
        for s in battle.scores {
            assert_eq!(dealt[s.actor], s.damage);
            assert_eq!(taken[s.actor], s.taken_hp + s.absorbed);
        }
    }
    assert!(transferred_seen && deferred_seen && absorbed_seen && overkill_seen);
}

#[test]
fn e3_recorded_opening_round_trips_without_using_observed_labels() {
    let study: serde_json::Value =
        from_str(include_str!("../examples/observed-timed.json")).unwrap();
    let r: Request = from_value(study["request"].clone()).unwrap();
    let p = r.prepare().unwrap();
    let saved = to_value(p.simulate(r.seed, true).unwrap()).unwrap();
    let restored: Request = from_value(saved["opening"]["request"].clone()).unwrap();
    let q = restored.prepare().unwrap();
    let again = to_value(q.simulate(restored.seed, true).unwrap()).unwrap();
    assert_eq!(saved, again);
    assert!(saved["opening"]["request"].get("actual").is_none());
    assert_eq!(saved["replay"]["equipment"].as_array().unwrap().len(), 2);
}
