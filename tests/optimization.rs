use jcc_s19_sim::{
    optimization::{Effort, Settings},
    Request, Ruleset,
};
use serde_json::json;

fn req() -> Request {
    serde_json::from_str(include_str!("../examples/2v2.json")).unwrap()
}
fn quick() -> Settings {
    Settings {
        effort: Effort::Quick,
        ..Default::default()
    }
}

#[test]
fn search_only_changes_eligible_allied_cells_and_does_not_leak_validation() {
    let mut before = req();
    before.seed = 17;
    let plan = before.prepare().unwrap();
    let settings = Settings {
        protect: Some(1),
        keep_rows: true,
        locked: vec![0],
        ..quick()
    };
    let result = plan.optimize(&settings).unwrap();
    assert_eq!(result.unique_candidates, 13);
    assert_eq!(result.rejected, 0);
    assert_eq!(result.simulated, 13 * 4 + 9 * 16 + 6 * 48);
    assert_eq!(result.validation_seed, 17 + 4 + 16);
    assert_eq!(json!(result), json!(plan.optimize(&settings).unwrap()));
    assert_eq!(json!(result.request), json!(before));
    assert_eq!(result.proposals.len(), 5);
    let mut previous_wins = u32::MAX;
    for proposal in &result.proposals {
        let mut after = proposal.request.clone();
        assert_eq!(proposal.changes.len(), 1);
        let change = &proposal.changes[0];
        assert_eq!(
            (change.actor, change.name, change.from.as_str()),
            (1, "阿狸", "D6")
        );
        assert!(change.to.starts_with(['C', 'D']));
        assert_eq!(change.to, after.board[1].at);
        let mut original = before.clone();
        original.board[1].at = change.to.clone();
        assert_eq!(json!(after), json!(original));
        assert!(proposal.training.wins <= previous_wins);
        previous_wins = proposal.training.wins;
        after.seed = result.validation_seed;
        let mut first = before.clone();
        first.seed = after.seed;
        let a = first.prepare().unwrap();
        let b = after.prepare().unwrap();
        let paired = a.compare(&b, 48).unwrap();
        assert_eq!(
            result.baseline_validation.wins,
            paired.before.totals.board_wins
        );
        assert_eq!(proposal.validation.wins, paired.after.totals.board_wins);
        assert_eq!(
            proposal.validation.mean_duration_ms,
            paired.after.mean_duration_ms
        );
        assert_eq!(
            proposal.validation.protected_survival,
            Some(paired.after.totals.actors[1].survived as f64 / 48.)
        );
        assert_eq!(
            proposal.gained,
            paired.transitions[1][0] + paired.transitions[2][0] + paired.transitions[3][0]
        );
        assert_eq!(
            proposal.lost,
            paired.transitions[0][1..].iter().sum::<u32>()
        );
        assert!((proposal.win_rate_delta - paired.board_win_rate_delta).abs() < 1e-12);
        assert_eq!(
            proposal.first_gain_seed,
            paired.first_seed_by_transition[1..]
                .iter()
                .filter_map(|r| r[0])
                .min()
        );
        assert_eq!(
            proposal.first_loss_seed,
            paired.first_seed_by_transition[0][1..]
                .iter()
                .flatten()
                .copied()
                .min()
        );
    }
}

#[test]
fn one_step_enumerates_free_cells_and_swaps_once() {
    let mut r = req();
    r.profile = Ruleset::Tft;
    let full = r.prepare().unwrap().optimize(&quick()).unwrap();
    assert_eq!(full.unique_candidates, 2 * 26 + 1);
    r.board[1] = r.board[0].clone();
    r.board[1].at = "B1".into();
    let distinct = r.prepare().unwrap().optimize(&quick()).unwrap();
    assert_eq!(distinct.unique_candidates, 2 * 26);
    let mut duel: Request = serde_json::from_str(include_str!("../examples/duel.json")).unwrap();
    duel.opponent[0].star = Some(3);
    duel.board[0].star = Some(1);
    let no_gain = duel.prepare().unwrap().optimize(&quick()).unwrap();
    assert_eq!(no_gain.unique_candidates, 27);
    assert!(no_gain.recommended.is_none());
}

#[test]
fn search_validates_constraints_and_the_whole_seed_interval() {
    let mut r = req();
    let plan = r.prepare().unwrap();
    for locked in [vec![1, 1], vec![0, 1], vec![2], vec![usize::MAX]] {
        assert!(plan.optimize(&Settings { locked, ..quick() }).is_err());
    }
    assert!(plan
        .optimize(&Settings {
            protect: Some(2),
            ..quick()
        })
        .is_err());
    r.seed = u32::MAX - 66;
    assert!(r.prepare().unwrap().optimize(&quick()).is_err());
    r.seed -= 1;
    assert!(r.prepare().unwrap().optimize(&quick()).is_ok());
}

#[test]
fn balanced_beam_freezes_order_before_testing_new_seeds() {
    let r = req();
    let result = r.prepare().unwrap().optimize(&Settings::default()).unwrap();
    assert!(result.unique_candidates > 53);
    assert_eq!(result.validation_seed, 56);
    assert!(result
        .proposals
        .windows(2)
        .all(|x| x[0].training.wins >= x[1].training.wins));
    let top = &result.proposals[0];
    let qualifies = top.training.wins > result.baseline_training.wins
        && top.gained > top.lost
        && top.paired_p <= 0.05;
    assert_eq!(result.recommended, qualifies.then_some(0));
}
