use jcc_s19_sim::{Request, Ruleset};
use serde_json::json;

fn lineup() -> Request {
    serde_json::from_value(json!({
        "board":[{"hero":"塔里克","at":"A3"},{"hero":"佐伊","at":"A5"},
                 {"hero":"艾希","at":"B3"},{"hero":"奥拉夫","at":"D1"},
                 {"hero":"韦鲁斯","at":"D2"},{"hero":"卡蜜尔","at":"D3"}],
        "opponent":[{"hero":"布隆","at":"A5"}],
        "board_options":{"auto_instruments":true}
    }))
    .unwrap()
}

#[test]
fn automatic_instrument_avoids_reserved_idol_with_stable_coverage() {
    for profile in [Ruleset::Jcc, Ruleset::Tft] {
        let mut r = lineup();
        r.profile = profile;
        assert_eq!(r.prepare().unwrap().opening().instruments[0], &[3]);
        r.board_options.idol = Some("A4".into());
        let prepared = r.prepare().unwrap();
        assert_eq!(prepared.opening().instruments[0], &[16]);
        assert_eq!(r.preview().unwrap()[0].instruments, vec![16]);
        let mut manual = r.clone();
        manual.board_options.auto_instruments = false;
        manual.board_options.instruments = vec!["C3".into()];
        assert_eq!(
            prepared.sample(4).unwrap().totals,
            manual.prepare().unwrap().sample(4).unwrap().totals
        );
        r.swap_sides();
        assert_eq!(r.prepare().unwrap().opening().instruments[1], &[16]);
    }
}

#[test]
fn automatic_instrument_avoids_copy_and_explicit_conflicts_still_error() {
    let mut r = lineup();
    let v = serde_json::to_value(&r).unwrap();
    let mut v = v;
    v["board"]
        .as_array_mut()
        .unwrap()
        .push(json!({"hero":"洛","at":"D7"}));
    r = serde_json::from_value(v).unwrap();
    let first = r.preview().unwrap()[0].instruments[0];
    let original = format!("{}{}", (b'A' + (first / 7) as u8) as char, first % 7 + 1);
    r.board_options.copies = vec![original.clone()];
    assert!(!r.prepare().unwrap().opening().instruments[0].contains(&first));
    r.board_options.auto_instruments = false;
    r.board_options.instruments = vec![original];
    assert!(r.prepare().is_err());
    r.board_options.instruments.clear();
    r.board_options.auto_instruments = true;
    r.board_options.copies = vec!["A3".into()];
    assert!(r.prepare().is_err());
}
