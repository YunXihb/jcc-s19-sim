//! IN-03 integration tests: Gambler's Blade gold deposit, 30-gold cap, non-holder isolation,
//! attack counts within time windows, swap_sides symmetry, and Thief's Gloves compatibility.
use jcc_s19_sim::{report::Outcome, Request};
use serde_json::from_str;

fn gambler_fixture(board_gold: Option<u16>, opponent_gold: Option<u16>) -> Request {
    let mut r: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "盖伦", "at": "A4", "items": []},
            {"hero": "霞", "at": "D4", "items": [6065]}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4", "items": []},
            {"hero": "阿狸", "at": "D4", "items": []}
          ]
        }"#,
    )
    .unwrap();
    r.board_options.gold = board_gold;
    r.opponent_options.gold = opponent_gold;
    r
}

fn attacks_in_window(
    req: &Request,
    seed: u32,
    actor: usize,
    max_tick: i32,
) -> (usize, Option<i32>) {
    let p = req.prepare().unwrap();
    let rep = p.simulate(seed, true).unwrap();
    let attacks: Vec<_> = rep
        .replay
        .unwrap()
        .attacks
        .into_iter()
        .filter(|a| a.source == actor && a.tick <= max_tick)
        .collect();
    (attacks.len(), attacks.first().map(|a| a.tick))
}

#[test]
fn gambler_gold_handles_omitted_zero_one_cap_30_31_and_out_of_range() {
    let omitted = gambler_fixture(None, None);
    let zero = gambler_fixture(Some(0), None);
    let one = gambler_fixture(Some(1), None);
    let thirty = gambler_fixture(Some(30), None);
    let thirty_one = gambler_fixture(Some(31), None);

    // Check assumption strings distinguish omitted vs explicit 0 vs capped (>30).
    let p_omitted = omitted.prepare().unwrap();
    assert!(p_omitted
        .opening()
        .assumptions
        .iter()
        .any(|s| s.contains("未传金币存款")));

    let p_zero = zero.prepare().unwrap();
    assert!(p_zero
        .opening()
        .assumptions
        .iter()
        .any(|s| s.contains("显式传入的 0 金币")));

    let p_one = one.prepare().unwrap();
    assert!(!p_one
        .opening()
        .assumptions
        .iter()
        .any(|s| s.contains("投机者之刃")));

    let p_30 = thirty.prepare().unwrap();
    assert!(!p_30
        .opening()
        .assumptions
        .iter()
        .any(|s| s.contains("封顶")));

    let p_31 = thirty_one.prepare().unwrap();
    let open_31 = p_31.opening();
    assert_eq!(open_31.request.board_options.gold, Some(31));
    assert!(open_31
        .assumptions
        .iter()
        .any(|s| s.contains("30 金币封顶")));

    // Out-of-range >1000 is rejected.
    let too_much = gambler_fixture(Some(1001), None);
    assert!(too_much.prepare().is_err());

    // Omitted and explicit 0 produce identical combat numbers (base attack speed).
    for seed in 0..8 {
        let a = p_omitted.simulate(seed, true).unwrap();
        let b = p_zero.simulate(seed, true).unwrap();
        assert_eq!(a.outcome, b.outcome);
        assert_eq!(a.duration_ms, b.duration_ms);
        assert_eq!(a.scores, b.scores);
        assert_eq!(a.replay.unwrap().hits.len(), b.replay.unwrap().hits.len());
    }

    // 30 and 31 produce bit-identical attacks, duration, and scores (same 30-gold cap).
    for seed in 0..8 {
        let r30 = p_30.simulate(seed, true).unwrap();
        let r31 = p_31.simulate(seed, true).unwrap();
        assert_eq!(r30.outcome, r31.outcome);
        assert_eq!(r30.duration_ms, r31.duration_ms);
        assert_eq!(r30.scores, r31.scores);
        assert_eq!(
            r30.replay.unwrap().attacks.len(),
            r31.replay.unwrap().attacks.len()
        );
    }

    // Attack count inside first 10 seconds (ticks 0..=40): 30 gold strictly > 0 gold, first attack intact.
    let (cnt_0, first_0) = attacks_in_window(&zero, 0, 1, 40);
    let (cnt_1, _) = attacks_in_window(&one, 0, 1, 40);
    let (cnt_30, first_30) = attacks_in_window(&thirty, 0, 1, 40);
    let (cnt_31, first_31) = attacks_in_window(&thirty_one, 0, 1, 40);
    assert!(first_0.is_some());
    assert_eq!(first_30, first_31);
    assert!(
        cnt_30 > cnt_0,
        "expected more attacks at 30g ({cnt_30}) than 0g ({cnt_0})"
    );
    assert!(cnt_30 >= cnt_1 && cnt_1 >= cnt_0);
    assert_eq!(cnt_30, cnt_31);
}

#[test]
fn non_holder_gold_is_inert_and_holder_follows_instance_on_duplicates_and_moves() {
    // Non-holder side: gold=None, 0, 30, 500 all valid and yield identical battle.
    let mut bare: Request = from_str(include_str!("../examples/duel.json")).unwrap();
    let p_base = bare.prepare().unwrap();
    let base_rep = p_base.simulate(0, false).unwrap();
    for g in [Some(0), Some(30), Some(500)] {
        bare.board_options.gold = g;
        let p = bare.prepare().unwrap();
        let rep = p.simulate(0, false).unwrap();
        assert_eq!(rep.outcome, base_rep.outcome);
        assert_eq!(rep.duration_ms, base_rep.duration_ms);
        assert_eq!(rep.scores, base_rep.scores);
    }

    // Duplicate champions: only the second Xayah wears Gambler's Blade; moving it keeps the boost.
    let mut dup: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board_options": {"gold": 30},
          "board": [
            {"hero": "霞", "at": "D1", "items": []},
            {"hero": "霞", "at": "D7", "items": [6065]}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4", "items": [2025, 2027]}
          ]
        }"#,
    )
    .unwrap();
    let (plain_attacks, _) = attacks_in_window(&dup, 0, 0, 40);
    let (holder_attacks, _) = attacks_in_window(&dup, 0, 1, 40);
    assert!(
        holder_attacks > plain_attacks,
        "Gambler holder ({holder_attacks}) must attack faster than plain duplicate ({plain_attacks})"
    );
    // Swap positions between the two duplicates -> actor 1 (still wearing Gambler) stays faster.
    dup.board[0].at = "D7".into();
    dup.board[1].at = "D1".into();
    let (plain_moved, _) = attacks_in_window(&dup, 0, 0, 40);
    let (holder_moved, _) = attacks_in_window(&dup, 0, 1, 40);
    assert!(holder_moved > plain_moved);
}

#[test]
fn both_sides_gold_swap_sides_and_thief_gloves_stay_symmetric() {
    let mut req: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board_options": {"gold": 30},
          "opponent_options": {"gold": 5},
          "board": [
            {"hero": "盖伦", "at": "A4", "items": ["秘法手套"]},
            {"hero": "霞", "at": "D4", "items": [6065]}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4", "items": ["秘法手套"]},
            {"hero": "阿狸", "at": "D4", "items": [6065]}
          ]
        }"#,
    )
    .unwrap();
    let mut swapped = req.clone();
    swapped.swap_sides();
    assert_eq!(swapped.board_options.gold, Some(5));
    assert_eq!(swapped.opponent_options.gold, Some(30));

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
        assert_eq!(a.scores[0].hp, b.scores[2].hp, "seed {seed}");
        assert_eq!(a.scores[1].hp, b.scores[3].hp, "seed {seed}");
        assert_eq!(a.scores[2].hp, b.scores[0].hp, "seed {seed}");
        assert_eq!(a.scores[3].hp, b.scores[1].hp, "seed {seed}");
    }

    // Opponent gold independently speeds up opponent's Gambler's Blade without touching board.
    let (opp_5, _) = attacks_in_window(&req, 0, 3, 40);
    req.opponent_options.gold = Some(30);
    let (opp_30, _) = attacks_in_window(&req, 0, 3, 40);
    assert!(
        opp_30 > opp_5,
        "opponent gold must affect opponent Gambler ({opp_30} vs {opp_5})"
    );

    // Legacy request omits gold cleanly when serialized.
    let legacy: Request = from_str(include_str!("../examples/duel.json")).unwrap();
    let json = serde_json::to_value(&legacy).unwrap();
    assert!(json["board_options"].get("gold").is_none());
    assert!(json["opponent_options"].get("gold").is_none());
}

#[test]
fn thief_gloves_rng_ignores_unnormalized_or_inert_gold_on_mirrored_boards() {
    // Mirrored teams with Thief's Gloves + Gambler's Blade: gold=30 and gold=31 must produce
    // identical Thief's Gloves rolls and combat outcomes across seeds (no raw_gold leak).
    let mut mirror_gambler: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board_options": {"gold": 30},
          "opponent_options": {"gold": 30},
          "board": [
            {"hero": "盖伦", "at": "A4", "items": ["秘法手套"]},
            {"hero": "霞", "at": "D4", "items": [6065]}
          ],
          "opponent": [
            {"hero": "盖伦", "at": "A4", "items": ["秘法手套"]},
            {"hero": "霞", "at": "D4", "items": [6065]}
          ]
        }"#,
    )
    .unwrap();
    let p_30 = mirror_gambler.prepare().unwrap();
    mirror_gambler.board_options.gold = Some(31);
    let p_31 = mirror_gambler.prepare().unwrap();
    for seed in 0..8 {
        let a = p_30.simulate(seed, false).unwrap();
        let b = p_31.simulate(seed, false).unwrap();
        assert_eq!(a.outcome, b.outcome, "30 vs 31 seed {seed}");
        assert_eq!(a.duration_ms, b.duration_ms, "30 vs 31 seed {seed}");
        assert_eq!(a.scores, b.scores, "30 vs 31 seed {seed}");
    }

    // Mirrored teams with Thief's Gloves and NO Gambler's Blade: None vs Some(0) vs Some(30)
    // must leave Thief's Gloves rolls completely untouched.
    let mut mirror_bare: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "盖伦", "at": "A4", "items": ["秘法手套"]}
          ],
          "opponent": [
            {"hero": "盖伦", "at": "A4", "items": ["秘法手套"]}
          ]
        }"#,
    )
    .unwrap();
    let p_none = mirror_bare.prepare().unwrap();
    mirror_bare.board_options.gold = Some(0);
    let p_zero = mirror_bare.prepare().unwrap();
    mirror_bare.board_options.gold = Some(30);
    let p_inert = mirror_bare.prepare().unwrap();
    for seed in 0..8 {
        let base = p_none.simulate(seed, false).unwrap();
        for (label, other) in [("Some(0)", &p_zero), ("inert Some(30)", &p_inert)] {
            let rep = other.simulate(seed, false).unwrap();
            assert_eq!(rep.outcome, base.outcome, "{label} seed {seed}");
            assert_eq!(rep.duration_ms, base.duration_ms, "{label} seed {seed}");
            assert_eq!(rep.scores, base.scores, "{label} seed {seed}");
        }
    }
}
