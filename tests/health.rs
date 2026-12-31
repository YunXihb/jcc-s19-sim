use jcc_s19_sim::{
    evaluation::{Case, CaseSet, HealthReading},
    Request, Ruleset,
};
use serde_json::{json, to_value};

fn fixture() -> Case {
    serde_json::from_str(include_str!("../examples/observed-timed.json")).unwrap()
}

fn point(actor: usize, at_ms: u32, percent: f64) -> HealthReading {
    HealthReading {
        actor,
        at_ms,
        percent,
    }
}

#[test]
fn reading_a_bar_never_changes_a_forecast_or_randomness() {
    let mut c = fixture();
    let p = c.request.prepare().unwrap();
    let expected = p.sample(24).unwrap();
    let baseline = p.evaluate(24, &c.actual).unwrap();
    assert_eq!(baseline.health.len(), 46);
    assert_eq!(baseline.health.iter().filter(|p| p.actor == 0).count(), 19);
    assert_eq!(
        to_value(&expected).unwrap(),
        to_value(&baseline.prediction).unwrap()
    );
    c.actual.health[7].percent = 1.25;
    let changed = p.evaluate(24, &c.actual).unwrap();
    assert_eq!(
        to_value(&expected).unwrap(),
        to_value(&changed.prediction).unwrap()
    );
    assert_eq!(baseline.health[7].mean_pct, changed.health[7].mean_pct);
    assert_ne!(baseline.health[7].error_pp, changed.health[7].error_pp);
    assert_eq!(baseline.brier, changed.brier);
    c.actual.health.clear();
    let ordinary = p.evaluate(24, &c.actual).unwrap();
    assert_eq!(ordinary.prediction.totals, expected.totals);
    assert!(to_value(ordinary).unwrap().get("health").is_none());
}

#[test]
fn checkpoints_use_per_frame_maxima_nearest_ticks_and_terminal_positions() {
    let mut c = fixture();
    c.request.board[1].timed_items =
        serde_json::from_value(json!([{"at_ms":1500,"item":1007}])).unwrap();
    c.actual.duration_ms = None;
    c.actual.health = vec![
        point(1, 1500, 80.),
        point(1, 45000, 10.),
        point(1, 1374, 100.),
        point(0, 1375, 75.),
    ];
    let p = c.request.prepare().unwrap();
    let report = p.evaluate(8, &c.actual).unwrap();
    let pairs = report
        .health
        .iter()
        .map(|p| (p.actor, p.tick))
        .collect::<Vec<_>>();
    assert_eq!(pairs, [(0, 6), (1, 5), (1, 6), (1, 180)]);
    assert_eq!(report.health[2].mean_pct, 100.);
    assert_eq!(report.health[2].error_pp, 20.);
    assert_eq!(report.health[3].ended_before, 8);
    for check in report.health {
        let mut reference = vec![];
        for i in 0..8 {
            let frames = p
                .simulate(c.request.seed + i, true)
                .unwrap()
                .replay
                .unwrap()
                .frames;
            let u = &frames[check.tick.min(frames.len() - 1)].actors[check.actor];
            reference.push(100. * f64::from(u.hp) / f64::from(u.max_hp));
        }
        assert_eq!(check.mean_pct, reference.iter().sum::<f64>() / 8.);
        assert_eq!(
            check.min_pct,
            reference.iter().copied().reduce(f64::min).unwrap()
        );
        assert_eq!(
            check.max_pct,
            reference.iter().copied().reduce(f64::max).unwrap()
        );
    }
}

#[test]
fn bad_observations_fail_without_silently_merging_or_clamping() {
    let mut c = fixture();
    let p = c.request.prepare().unwrap();
    for points in [
        vec![point(5, 0, 50.)],
        vec![point(0, 45001, 0.)],
        vec![point(0, 27334, 0.)],
        vec![point(0, 0, -0.01)],
        vec![point(0, 1000, 100.1)],
        vec![point(1, 125, 25.), point(1, 265, 25.)],
    ] {
        c.actual.health = points;
        assert!(p.evaluate(4, &c.actual).is_err());
    }
    c.actual.health = vec![point(0, 0, 100.), point(2, 0, 100.)];
    assert!(p.evaluate(1, &c.actual).is_ok());
    c.actual.duration_ms = None;
    c.actual.health = vec![point(0, u32::MAX, 5.)];
    assert!(p.evaluate(1, &c.actual).is_err());
}

#[test]
fn comparison_uses_only_actual_checkpoints_and_preserves_repeated_actor_ids() {
    let mut c = fixture();
    c.runs = 3;
    c.actual.health = vec![point(0, 0, 80.), point(1, 0, 90.)];
    let mut b = fixture();
    b.runs = 1;
    b.actual.health.clear();
    let study: CaseSet = serde_json::from_value(
        json!({"cases":[{"name":"two","payload":c},{"name":"none","payload":b}]}),
    )
    .unwrap();
    let report = study.evaluate().unwrap();
    assert_eq!(report.health_mae_pp.count, 2);
    assert_eq!(report.health_mae_pp.mean, Some(15.0));
    assert_eq!(report.health_match_mae_pp.count, 1);
    assert_eq!(report.health_match_mae_pp.mean, Some(15.0));
    assert_eq!(report.results[0].health.len(), 2);
    assert!(report.results[1].health.is_empty());
}

#[test]
fn match_weighting_counts_a_longer_trace_once() {
    let mut a = fixture();
    a.runs = 3;
    a.actual.health = vec![point(0, 0, 80.), point(1, 0, 90.)];
    let mut b = fixture();
    b.runs = 1;
    b.actual.health = vec![point(0, 0, 100.)];
    let study: CaseSet = serde_json::from_value(
        json!({"cases":[{"name":"two","payload":a},{"name":"one","payload":b}]}),
    )
    .unwrap();
    let report = study.evaluate().unwrap();
    assert_eq!(report.health_mae_pp.count, 3);
    assert_eq!(report.health_mae_pp.mean, Some(10.0));
    assert_eq!(report.health_match_mae_pp.count, 2);
    assert_eq!(report.health_match_mae_pp.mean, Some(7.5));
}

fn blocks(r: &Request) -> Vec<i32> {
    let p = r.prepare().unwrap();
    let rounds = p.simulate(r.seed, true).unwrap().replay.unwrap();
    rounds
        .hits
        .iter()
        .filter(|h| h.contact.target == 0 && h.contact.source == 2 && h.packet == 47)
        .take(10)
        .map(|h| h.flat_block)
        .collect()
}

#[test]
fn two_competing_interpretations_are_opt_in_and_independent() {
    let r = fixture().request;
    assert!(to_value(&r).unwrap().get("kennen_block").is_none());
    assert_eq!(blocks(&r), vec![16; 10]);
    for (brief, grouped, first) in [(true, false, 9), (false, true, 16), (true, true, 9)] {
        let mut variant = r.clone();
        variant.kennen_block.use_star_tooltip = brief;
        variant.kennen_block.share_seraphine_channel = grouped;
        let mut expected = vec![if grouped { 0 } else { first }; 10];
        expected[0] = first;
        assert_eq!(blocks(&variant), expected);
        assert!(variant
            .prepare()
            .unwrap()
            .opening()
            .assumptions
            .iter()
            .any(|s| s.contains("格挡实验")));
        variant.profile = Ruleset::Tft;
        assert!(variant.preview().is_err() && variant.prepare().is_err());
    }
    assert_eq!(blocks(&r), vec![16; 10]);
}

#[test]
fn star_tooltip_changes_neither_one_star_nor_an_unrelated_matchup() {
    let mut r = fixture().request;
    r.board[0].star = Some(1);
    let before = r.prepare().unwrap().sample(12).unwrap().totals;
    r.kennen_block.use_star_tooltip = true;
    assert_eq!(before, r.prepare().unwrap().sample(12).unwrap().totals);
    let mut other: Request = serde_json::from_str(include_str!("../examples/duel.json")).unwrap();
    let before = other.prepare().unwrap().sample(12).unwrap().totals;
    other.kennen_block.use_star_tooltip = true;
    other.kennen_block.share_seraphine_channel = true;
    assert_eq!(before, other.prepare().unwrap().sample(12).unwrap().totals);
}
