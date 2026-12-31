//! IN-02 integration tests: 9 history-requiring augments, fourcing, running_wild,
//! per-unit prior counters, duplicate champions, Thief's Gloves, swap_sides & optimization.
use jcc_s19_sim::{
    catalog::Reference,
    optimization::{Effort, Settings},
    report::Outcome,
    Placement, Request, SideHistoryInput, Track, UnitBoostsInput, UnitHistoryInput,
};
use serde_json::{from_str, json};

fn base_2v2() -> Request {
    from_str(include_str!("../examples/2v2.json")).unwrap()
}

fn sim_summary(req: &Request, seed: u32) -> (Outcome, i32, i32, i64) {
    let p = req.prepare().unwrap();
    let rep = p.simulate(seed, false).unwrap();
    (
        rep.outcome,
        rep.duration_ms,
        rep.scores[0].hp,
        rep.scores[0].damage,
    )
}

fn opening_max_hps(req: &Request) -> Vec<i32> {
    let p = req.prepare().unwrap();
    let rep = p.simulate(0, true).unwrap();
    rep.replay.unwrap().frames[0]
        .actors
        .iter()
        .map(|a| a.max_hp)
        .collect()
}

#[test]
fn all_nine_history_augments_reject_missing_and_apply_explicit_values() {
    // 1. early_learnings -> pvp_rounds
    let mut r = base_2v2();
    r.augments = vec![serde_json::from_value(json!("early_learnings")).unwrap()];
    let err = r.prepare().err().expect("missing pvp_rounds must fail");
    assert!(
        err.contains("pvp_rounds") && err.contains("prior augment counters"),
        "{err}"
    );

    r.board_options.history = Some(SideHistoryInput {
        pvp_rounds: Some(0),
        ..Default::default()
    });
    let zero_rep = sim_summary(&r, 0);
    r.board_options.history.as_mut().unwrap().pvp_rounds = Some(15);
    let high_rep = sim_summary(&r, 0);
    assert_ne!(zero_rep, high_rep);
    // Extra pvp_rounds without early_learnings is rejected.
    r.augments.clear();
    assert!(r.prepare().is_err());

    // 2 & 3. investment_strategy & investment_strategy_ii -> interest (0 vs 20 vs out-of-range)
    for (tag, expected_gain_per_unit) in [
        ("investment_strategy", 8 * 20),
        ("investment_strategy_ii", 10 * 20),
    ] {
        let mut r = base_2v2();
        r.augments = vec![serde_json::from_value(json!(tag)).unwrap()];
        let err = r.prepare().err().expect("missing interest must fail");
        assert!(
            err.contains("interest") && err.contains("prior augment counters"),
            "{err}"
        );

        r.board_options.history = Some(SideHistoryInput {
            interest: Some(0),
            ..Default::default()
        });
        let hp0 = opening_max_hps(&r)[0];
        r.board_options.history.as_mut().unwrap().interest = Some(20);
        let hp20 = opening_max_hps(&r)[0];
        assert_eq!(hp20 - hp0, expected_gain_per_unit, "mismatch for {tag}");

        r.board_options.history.as_mut().unwrap().interest = Some(1001);
        assert!(r.prepare().is_err(), "{tag} >1000 must fail");
    }

    // 4. comeback_story -> lost_health
    let mut r = base_2v2();
    r.augments = vec![serde_json::from_value(json!("comeback_story")).unwrap()];
    let err = r.prepare().err().unwrap();
    assert!(
        err.contains("lost_health") && err.contains("prior augment counters"),
        "{err}"
    );
    r.board_options.history = Some(SideHistoryInput {
        lost_health: Some(0),
        ..Default::default()
    });
    let hp0 = opening_max_hps(&r)[0];
    r.board_options.history.as_mut().unwrap().lost_health = Some(50);
    assert_eq!(opening_max_hps(&r)[0] - hp0, 200);
    r.board_options.history.as_mut().unwrap().lost_health = Some(1001);
    assert!(r.prepare().is_err());

    // 5. gathering_storm -> executions (needs Pentakill member)
    let mut r = base_2v2();
    r.board[0].hero = Reference::Text("约里克".into());
    r.augments = vec![serde_json::from_value(json!("gathering_storm")).unwrap()];
    let err = r.prepare().err().unwrap();
    assert!(
        err.contains("executions") && err.contains("prior augment counters"),
        "{err}"
    );
    r.board_options.history = Some(SideHistoryInput {
        executions: Some(0),
        ..Default::default()
    });
    let hp0 = opening_max_hps(&r)[0];
    r.board_options.history.as_mut().unwrap().executions = Some(25);
    assert_eq!(opening_max_hps(&r)[0] - hp0, 200);
    r.board_options.history.as_mut().unwrap().executions = Some(1001);
    assert!(r.prepare().is_err());

    // 6. forever_burning_brighter -> gifts (needs Ionic Spark member)
    let mut r = base_2v2();
    r.board[0].hero = Reference::Text("盖伦".into());
    r.board[0].items = vec![Reference::Text("离子火花纹章".into())];
    r.augments = vec![serde_json::from_value(json!("forever_burning_brighter")).unwrap()];
    let err = r.prepare().err().unwrap();
    assert!(
        err.contains("gifts") && err.contains("prior augment counters"),
        "{err}"
    );
    r.board_options.history = Some(SideHistoryInput {
        gifts: Some(0),
        ..Default::default()
    });
    let rep0 = sim_summary(&r, 0);
    r.board_options.history.as_mut().unwrap().gifts = Some(500);
    let rep500 = sim_summary(&r, 0);
    assert_ne!(rep0, rep500);

    // 7. pain_into_passion -> bling (required on A side; rejected on B side)
    let mut r = base_2v2();
    r.board = vec![
        Placement {
            hero: Reference::Text("亚索".into()),
            at: "A4".into(),
            star: Some(2),
            items: vec![],
            timed_items: vec![],
            four_cost_bonus: false,
            running_wild: false,
            history: None,
        },
        Placement {
            hero: Reference::Text("凯南".into()),
            at: "A3".into(),
            star: Some(2),
            items: vec![],
            timed_items: vec![],
            four_cost_bonus: false,
            running_wild: false,
            history: None,
        },
        Placement {
            hero: Reference::Text("艾克".into()),
            at: "A5".into(),
            star: Some(2),
            items: vec![],
            timed_items: vec![],
            four_cost_bonus: false,
            running_wild: false,
            history: None,
        },
    ];
    r.augments = vec![serde_json::from_value(json!("pain_into_passion")).unwrap()];
    let err = r.prepare().err().unwrap();
    assert!(
        err.contains("bling") && err.contains("prior augment counters"),
        "{err}"
    );
    r.board_options.history = Some(SideHistoryInput {
        bling: Some(0),
        ..Default::default()
    });
    let hp0 = opening_max_hps(&r)[0];
    r.board_options.history.as_mut().unwrap().bling = Some(300);
    assert_eq!(opening_max_hps(&r)[0] - hp0, 100);
    // On B side, bling must be omitted.
    r.board_options.true_side = Some(Track::B);
    assert!(r.prepare().is_err());
    r.board_options.history = None;
    r.prepare().unwrap();

    // 8. deathbringer -> idol_takedowns
    let mut r = base_2v2();
    r.augments = vec![serde_json::from_value(json!("deathbringer")).unwrap()];
    let err = r.prepare().err().unwrap();
    assert!(
        err.contains("idol_takedowns") && err.contains("prior augment counters"),
        "{err}"
    );
    r.board_options.history = Some(SideHistoryInput {
        idol_takedowns: Some(0),
        ..Default::default()
    });
    r.prepare().unwrap();
    r.board_options.history.as_mut().unwrap().idol_takedowns = Some(2001);
    assert!(r.prepare().is_err());

    // 9. we_stick_together -> shared_trait (Chinese name & catalog ID accepted; non-regular rejected)
    let mut r = base_2v2();
    r.augments = vec![serde_json::from_value(json!("we_stick_together")).unwrap()];
    let err = r.prepare().err().unwrap();
    assert!(
        err.contains("shared_trait") && err.contains("requires a valid group index"),
        "{err}"
    );

    r.board_options.history = Some(SideHistoryInput {
        shared_trait: Some(Reference::Text("护卫".into())),
        ..Default::default()
    });
    let by_name = sim_summary(&r, 0);
    r.board_options.history.as_mut().unwrap().shared_trait = Some(Reference::Id(353));
    let by_id = sim_summary(&r, 0);
    assert_eq!(by_name, by_id);

    // Non-regular trait (523 独立音乐人) must be rejected.
    r.board_options.history.as_mut().unwrap().shared_trait = Some(Reference::Id(523));
    let err = r.prepare().err().unwrap();
    assert!(err.contains("requires a valid group index"), "{err}");
}

#[test]
fn fourcing_running_wild_and_personal_history_bind_by_instance_not_name() {
    // Two identical 4-cost champions (two 霞): only the second carries items and four_cost_bonus.
    let mut r: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "augments": ["fourcing"],
          "board": [
            {"hero": "霞", "at": "D1", "items": []},
            {"hero": "霞", "at": "D7", "items": [2010, 2011], "four_cost_bonus": true}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4"},
            {"hero": "阿狸", "at": "D4"}
          ]
        }"#,
    )
    .unwrap();
    let hp_with_equipped_holder = opening_max_hps(&r)[0];
    // Move four_cost_bonus to the itemless duplicate at D1 -> 0 items = 0 bonus HP (delta -200).
    r.board[0].four_cost_bonus = true;
    r.board[1].four_cost_bonus = false;
    let hp_with_empty_holder = opening_max_hps(&r)[0];
    assert_eq!(hp_with_equipped_holder - hp_with_empty_holder, 200);

    // Two four_cost_bonus flags on the same side must fail.
    r.board[1].four_cost_bonus = true;
    assert!(r.prepare().is_err());

    // Duplicate champions with personal NoScoutNoPivot fights history bind to exact instance.
    let mut r: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "augments": ["no_scout_no_pivot"],
          "board": [
            {"hero": "盖伦", "at": "A3"},
            {"hero": "盖伦", "at": "A5", "history": {"fights": 12}}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4"}
          ]
        }"#,
    )
    .unwrap();
    let hps = opening_max_hps(&r);
    assert!(hps[1] > hps[0], "second Garen must receive +12% HP");
    // Move second Garen from A5 to B6 -> bonus follows the instance.
    r.board[1].at = "B6".into();
    let hps_moved = opening_max_hps(&r);
    assert_eq!(hps_moved[1], hps[1]);
    assert_eq!(hps_moved[0], hps[0]);

    // running_wild on K/DA holder with Thief's Gloves succeeds and grants +30 HP.
    let mut rw: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "augments": ["running_wild"],
          "board": [
            {"hero": "阿狸", "at": "D4", "items": ["秘法手套"], "running_wild": true},
            {"hero": "阿狸", "at": "D7", "items": ["秘法手套"]}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4"}
          ]
        }"#,
    )
    .unwrap();
    let hp_rw = opening_max_hps(&rw)[0];
    rw.board[0].running_wild = false;
    let hp_base = opening_max_hps(&rw)[0];
    assert_eq!(hp_rw - hp_base, 30);

    // Item-specific prior stacks on Thief's Gloves must be rejected.
    rw.augments = vec![serde_json::from_value(json!("deadlier_caps")).unwrap()];
    rw.board[0].history = Some(UnitHistoryInput {
        cap_takedowns: 5,
        ..Default::default()
    });
    assert!(rw.prepare().is_err());

    // Consumable boosts + CappaJuice hats assumption behavior.
    let mut cappa: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "board": [
            {"hero": "阿狸", "at": "D4", "items": ["帽子饮品"]}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4"}
          ]
        }"#,
    )
    .unwrap();
    {
        let p = cappa.prepare().unwrap();
        let default_open = p.opening();
        assert!(default_open
            .assumptions
            .iter()
            .any(|s| s.contains("0 层帽子")));
    }
    let dmg_default = sim_summary(&cappa, 0).3;
    let hp_before_boost = opening_max_hps(&cappa)[0];
    cappa.board[0].history = Some(UnitHistoryInput {
        hats: Some(30),
        boosts: Some(UnitBoostsInput {
            health: 400,
            ..Default::default()
        }),
        ..Default::default()
    });
    {
        let p = cappa.prepare().unwrap();
        let filled_open = p.opening();
        assert!(!filled_open
            .assumptions
            .iter()
            .any(|s| s.contains("0 层帽子")));
        assert!(filled_open
            .assumptions
            .iter()
            .any(|s| s.contains("强化历史计数")));
    }
    assert_eq!(opening_max_hps(&cappa)[0] - hp_before_boost, 400);
    let dmg_hats = sim_summary(&cappa, 0).3;
    assert_ne!(dmg_default, dmg_hats);

    // If a second CappaJuice holder omits hats, the default-0 assumption must still appear.
    cappa.opponent[0].items = vec![Reference::Text("帽子饮品".into())];
    {
        let p = cappa.prepare().unwrap();
        assert!(p
            .opening()
            .assumptions
            .iter()
            .any(|s| s.contains("0 层帽子")));
    }
}

#[test]
fn preview_swap_sides_batch_and_optimization_preserve_history_and_thief_symmetry() {
    // Asymmetric fight with history, four_cost_bonus, and Thief's Gloves.
    let req: Request = from_str(
        r#"{
          "profile": "jcc-19.4",
          "round": "4-1",
          "star": 2,
          "augments": ["investment_strategy", "fourcing"],
          "board_options": {
            "level": 8,
            "history": {"interest": 25}
          },
          "board": [
            {"hero": "盖伦", "at": "A4", "items": ["秘法手套"]},
            {"hero": "霞", "at": "D4", "items": [2010], "four_cost_bonus": true}
          ],
          "opponent": [
            {"hero": "布隆", "at": "A4"},
            {"hero": "阿狸", "at": "D4", "items": ["珠光护手"]}
          ]
        }"#,
    )
    .unwrap();

    // Preview validates the same history contract as prepare.
    assert_eq!(req.preview().unwrap()[0].members.len(), 2);
    let mut bad_preview = req.clone();
    bad_preview.board_options.history = None;
    assert!(bad_preview.preview().is_err());

    // swap_sides mirrors outcome & HP identically across seeds even with Thief's Gloves.
    let mut swapped = req.clone();
    swapped.swap_sides();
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
    }

    // Batch sampling & optimization preserve history and four_cost_bonus on proposals.
    let batch = p_a.sample(8).unwrap();
    assert_eq!(batch.runs, 8);
    let recs = p_a
        .optimize(&Settings {
            effort: Effort::Quick,
            ..Default::default()
        })
        .unwrap();
    assert!(recs.unique_candidates > 0);
    for proposal in &recs.proposals {
        assert_eq!(
            proposal
                .request
                .board_options
                .history
                .as_ref()
                .and_then(|h| h.interest),
            Some(25)
        );
        assert!(proposal.request.board[1].four_cost_bonus);
        assert!(!proposal.request.board[0].four_cost_bonus);
        proposal.request.prepare().unwrap();
    }

    // Verify legacy example round-trips cleanly without adding empty history fields.
    let legacy: Request = from_str(include_str!("../examples/duel.json")).unwrap();
    let serialized = serde_json::to_value(&legacy).unwrap();
    assert!(serialized["board_options"].get("history").is_none());
    assert!(serialized["board"][0].get("four_cost_bonus").is_none());
    assert!(serialized["board"][0].get("running_wild").is_none());
    assert!(serialized["board"][0].get("history").is_none());
}
