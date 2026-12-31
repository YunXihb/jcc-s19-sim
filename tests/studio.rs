use jcc_s19_sim::{
    evaluation::Case,
    report::{Outcome, STEP_MS},
    Request,
};
use serde_json::{json, Value};
use std::process::Command;

fn formation() -> Request {
    serde_json::from_str(include_str!("../examples/8v8-jhin.json")).unwrap()
}

fn case() -> Case {
    serde_json::from_str(include_str!("../examples/validation.json")).unwrap()
}

#[test]
fn incomplete_edit_is_not_a_combat_request() {
    let mut r = formation();
    r.board.clear();
    let [empty, loaded] = r.preview().unwrap();
    assert!(empty.members.is_empty() && empty.traits.is_empty());
    assert_eq!(loaded.members[0].actor, 0);
    assert_eq!(loaded.members[0].cell, 25);
    assert!(r.prepare().is_err());
    r.opponent[0].at = "A5".into();
    assert!(r.preview().is_err());
    r.opponent.clear();
    assert!(r.preview().is_ok());
    r.round = "9-5".into();
    assert!(r.preview().is_err());
}

#[test]
fn batch_observations_match_all_launches_and_terminal_frames() {
    for raw in [
        include_str!("../examples/duel.json"),
        include_str!("../examples/8v8-jhin.json"),
        include_str!("../examples/8v8.json"),
        r#"{"board":[{"hero":"盖伦","at":"A4"},{"hero":"盖伦","at":"A3"}],
        "opponent":[{"hero":"布隆","at":"A5"},{"hero":"烬","at":"D6"}]}"#,
    ] {
        let mut r: Request = serde_json::from_str(raw).unwrap();
        r.seed = 7;
        let p = r.prepare().unwrap();
        let batch = p.sample(24).unwrap();
        let count = r.board.len() + r.opponent.len();
        let mut measured = vec![jcc_s19_sim::batch::ActorTotals::default(); count];
        let mut firsts = [None; 4];
        for seed in 7..31 {
            let res = p.simulate(seed, true).unwrap();
            let replay = res.replay.unwrap();
            let index = batch
                .outcome_order
                .iter()
                .position(|&o| o == res.outcome)
                .unwrap();
            firsts[index].get_or_insert(seed);
            for (i, m) in measured.iter_mut().enumerate() {
                m.survived += u32::from(replay.frames.last().unwrap().actors[i].hp > 0);
                if let Some(c) = replay.casts.iter().find(|e| e.source == i) {
                    m.sum_first_cast_ms += (c.tick * STEP_MS) as u64;
                    m.cast_runs += 1;
                }
                if let Some(j) = replay
                    .attacks
                    .iter()
                    .find(|e| e.source == i)
                    .and_then(|e| e.target)
                {
                    if j >= count {
                        m.first_attack_summon += 1
                    } else {
                        *m.first_attack_targets.entry(j).or_default() += 1
                    }
                }
            }
        }
        assert_eq!(batch.totals.first_seed_by_outcome, firsts);
        assert_eq!(batch.totals.actors, measured);
        for (i, m) in measured.iter().enumerate() {
            assert_eq!(m.mean_first_cast_ms(), batch.mean_first_cast_ms_by_actor[i]);
        }
    }
}

#[test]
fn each_transition_is_linked_to_a_replay_using_the_same_seed() {
    let mut before = formation();
    before.seed = 57;
    let mut after: Request = serde_json::from_str(include_str!("../examples/8v8.json")).unwrap();
    after.seed = 57;
    let (l, r) = (before.prepare().unwrap(), after.prepare().unwrap());
    let comparison = l.compare(&r, 48).unwrap();
    for (i, row) in comparison.first_seed_by_transition.iter().enumerate() {
        for (j, seed) in row.iter().enumerate() {
            assert_eq!(seed.is_some(), comparison.transitions[i][j] > 0);
            if let Some(seed) = seed {
                assert!((57..105).contains(seed));
                assert_eq!(
                    l.simulate(*seed, true).unwrap().outcome,
                    comparison.outcome_order[i]
                );
                assert_eq!(
                    r.simulate(*seed, true).unwrap().outcome,
                    comparison.outcome_order[j]
                );
            }
        }
    }
    assert!(comparison.first_outcome_change_seed.is_some());
}

#[test]
fn actuals_are_scored_after_prediction_and_never_condition_it() {
    let mut c = case();
    let p = c.request.prepare().unwrap();
    let first = p.evaluate(c.runs, &c.actual).unwrap();
    assert_eq!(first.brier, 0.);
    assert_eq!(first.units[0].first_attack_target_probability, Some(1.));
    assert_eq!(first.units[0].first_cast_error_ms, Some(0.));
    assert_eq!(first.units[0].damage_error, Some(0.));
    c.actual.outcome = Outcome::Opponent;
    c.actual.duration_ms = Some(20_250);
    c.actual.units[0].damage = Some(2320);
    c.actual.units[0].first_cast_ms = None;
    let second = p.evaluate(c.runs, &c.actual).unwrap();
    assert_eq!(first.prediction.totals, second.prediction.totals);
    assert_eq!(second.observed_outcome_probability, 0.);
    assert_eq!(second.brier, 2.);
    assert_eq!(second.duration_error_ms, Some(-1500.));
    assert_eq!(second.units[0].damage_error, Some(183.));
    assert_eq!(second.units[0].first_cast_error_ms, None);
    c.actual.duration_ms = None;
    c.actual.units.clear();
    let minimal = p.evaluate(3, &c.actual).unwrap();
    assert!(minimal.duration_error_ms.is_none() && minimal.units.is_empty());
}

#[test]
fn reject_incoherent_observations_and_impossible_ranges() {
    let base = case();
    let p = base.request.prepare().unwrap();
    for actual in [
        json!({"outcome":"board","duration_ms":0}),
        json!({"outcome":"board","units":[{"actor":0}]}),
        json!({"outcome":"board","units":[{"actor":2,"damage":1}]}),
        json!({"outcome":"board","units":[{"actor":0,"first_attack_target":0}]}),
        json!({"outcome":"board","units":[{"actor":0,"first_attack_target":2}]}),
        json!({"outcome":"board","units":[{"actor":0,"damage":1},{"actor":0,"damage":2}]}),
        json!({"outcome":"board","duration_ms":10,"units":[{"actor":1,"first_cast_ms":11}]}),
    ] {
        assert!(p
            .evaluate(1, &serde_json::from_value(actual).unwrap())
            .is_err());
    }
    assert!(p.evaluate(0, &base.actual).is_err());
    let mut r = base.request;
    r.seed = u32::MAX;
    assert!(r.prepare().unwrap().evaluate(2, &base.actual).is_err());
}

#[test]
fn evaluate_cli_exports_the_same_four_class_scores() {
    let result = Command::new(env!("CARGO_BIN_EXE_jcc-s19-sim"))
        .args(["evaluate", "examples/validation.json"])
        .output()
        .unwrap();
    assert!(result.status.success());
    let body: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(body["brier"], 0.0);
    assert_eq!(body["prediction"]["opening"]["request"]["seed"], 0);
    assert_eq!(body["prediction"]["totals"]["board_wins"], 1);
    assert_eq!(body["units"][0]["damage_error"], 0.0);
}

fn case_set() -> jcc_s19_sim::evaluation::CaseSet {
    serde_json::from_str(include_str!("../examples/validation-set.json")).unwrap()
}

#[test]
fn case_set_weights_matches_equally_and_omits_unobserved_data() {
    use jcc_s19_sim::evaluation::Metric;
    let mut set = case_set();
    let original = set.evaluate().unwrap();
    assert_eq!(original.total_runs, 10);
    assert_eq!(original.mean_brier, 1.0); // Each of two matches counts once, even with 1 vs 9 runs.
    assert_eq!(original.comparison.majority_correct, 1);
    assert_eq!(original.comparison.no_majority, 0);
    assert_eq!(original.comparison.always_board_brier, 1.0);
    assert_eq!(original.comparison.always_opponent_brier, 1.0);
    assert_eq!(original.comparison.even_brier, 0.5);
    assert_eq!(original.results.len(), 2);
    assert_eq!(original.results[1].units[0].damage_error, Some(200.0));
    assert_eq!(
        original.duration_mae_ms,
        Metric {
            count: 1,
            mean: Some(0.)
        }
    );
    assert_eq!(original.first_cast_mae_ms.count, 1);
    assert_eq!(
        original.damage_mae,
        Metric {
            count: 2,
            mean: Some(100.)
        }
    );
    assert_eq!(original.first_attack_target_probability.mean, Some(1.0));
    let first = &mut set.cases[0].payload.actual;
    first.duration_ms = None;
    first.units[0].first_attack_target = None;
    first.units[0].damage = Some(2703);
    let changed = set.evaluate().unwrap();
    assert_eq!(changed.results[0].units[0].damage_error, Some(-200.0));
    assert_eq!(changed.damage_mae.mean, Some(200.0));
    assert_eq!(
        changed.duration_mae_ms,
        Metric {
            count: 0,
            mean: None
        }
    );
    assert_eq!(changed.first_attack_target_probability.mean, None);
    assert_eq!(original.mean_brier, changed.mean_brier);
}

#[test]
fn case_set_reports_the_bad_row_and_cli_accepts_stdin() {
    use std::io::Write;
    use std::process::Stdio;
    let mut set = case_set();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_jcc-s19-sim"))
        .args(["evaluate-set", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    cmd.stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&set).unwrap())
        .unwrap();
    let result = cmd.wait_with_output().unwrap();
    assert!(result.status.success());
    assert_eq!(
        result.stdout,
        [
            serde_json::to_vec(&set.evaluate().unwrap()).unwrap(),
            vec![b'\n']
        ]
        .concat()
    );
    set.cases[1].payload.actual.units[0].actor = 100;
    let err = set.evaluate().unwrap_err();
    assert!(err.contains("第 2 条") && err.contains(&set.cases[1].name));
    set.cases.clear();
    assert!(set.evaluate().is_err());
}

#[test]
fn equal_splits_and_nonbinary_outcomes_have_explicit_baselines() {
    use jcc_s19_sim::report::Outcome;
    let mut set = case_set();
    for (case, outcome) in set
        .cases
        .iter_mut()
        .zip([Outcome::DoubleKo, Outcome::Timeout])
    {
        let payload = &mut case.payload;
        payload.request = serde_json::from_str(include_str!("../examples/8v8-jhin.json")).unwrap();
        // The first two seeds disagree. Neither side has a strict majority.
        payload.runs = 2;
        payload.actual.outcome = outcome;
        payload.actual.units.clear();
    }
    let report = set.evaluate().unwrap();
    assert_eq!(report.comparison.matches, 2);
    assert_eq!(report.comparison.scheduled_matches, 0);
    assert_eq!(report.comparison.majority_correct, 0);
    assert_eq!(report.comparison.no_majority, 2);
    assert!(report.results.iter().all(|r| r.majority.is_none()));
    assert_eq!(report.comparison.even_brier, 1.5);
    assert_eq!(report.comparison.always_board_brier, 2.);
    assert_eq!(report.comparison.always_opponent_brier, 2.);
    assert_eq!(report.mean_brier, 1.5);
}
