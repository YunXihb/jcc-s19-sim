use serde_json::Value;
use std::io::Write;
use std::process::{Command, Stdio};

fn json(args: &[&str]) -> Value {
    let result = Command::new(env!("CARGO_BIN_EXE_jcc-s19-sim"))
        .args(args)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(&result.stdout).unwrap()
}
#[test]
fn compact_and_replay_are_interoperable() {
    let quick = json(&["run", "examples/duel.json"]);
    let full = json(&["replay", "examples/duel.json"]);
    assert_eq!(quick["scores"], full["scores"]);
    assert!(quick.get("replay").is_none());
    assert_eq!(full["replay"]["frames"].as_array().unwrap().len(), 76);
    assert_eq!(full["replay"]["movements"][0]["to"], 23);
    assert_eq!(full["replay"]["stuns"][1]["tick"], 40);
    assert_eq!(
        json(&["run", "examples/duel.json", "--swap"])["outcome"],
        "opponent"
    );
    let check = json(&[
        "check",
        "examples/2v2.json",
        "--profile",
        "tft-19.1c",
        "--seed",
        "19",
    ]);
    assert_eq!(check["request"]["profile"], "tft-19.1c");
    assert_eq!(check["request"]["seed"], 19);
}
#[test]
fn grid_and_data_stay_available_offline() {
    let g = json(&["grid", "64"]);
    assert_eq!(g["cells"].as_array().unwrap().len(), 56);
    assert_eq!(g["cells"][31]["at"], "A4");
    assert_eq!(g["cells"][31]["x"], 192.);
    let c = json(&["catalog"]);
    assert_eq!(c["catalog"]["heroes"].as_array().unwrap().len(), 94);
    assert_eq!(c["panel_changes"].as_array().unwrap().len(), 31);
}
#[test]
fn sample_and_compare_have_the_same_scores() {
    let a = json(&["sample", "examples/8v8-jhin.json", "8"]);
    let pair = json(&[
        "compare",
        "examples/8v8-jhin.json",
        "examples/8v8.json",
        "8",
    ]);
    assert_eq!(a, pair["before"]);
    assert_eq!(pair["first_outcome_change_seed"], 0);
}
#[test]
fn rejects_invalid_input_without_writing_partial_json() {
    for args in [
        &["run", "-"][..],
        &["sample", "examples/2v2.json", "0"],
        &["grid", "NaN"],
        &["grid", "--swap"],
        &["run", "examples/duel.json", "--seed", "x"],
        &["check", "--unknown"],
    ] {
        let result = Command::new(env!("CARGO_BIN_EXE_jcc-s19-sim"))
            .args(args)
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(2));
        assert!(result.stdout.is_empty() && !result.stderr.is_empty());
    }
}
#[test]
fn compatibility_with_reference_request_shape() {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_jcc-s19-sim"))
        .args(["run", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let input = r#"{"version":"19.4","review":true,"star":2,"board":[{"hero":"4567","at":"A4"}],
          "opponent":[{"hero":"布隆","at":"A4"}],"augments":[],"opponentAugments":[]}"#;
    cmd.stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let result = cmd.wait_with_output().unwrap();
    assert!(result.status.success());
    let r: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(r["replay"]["frames"][12]["actors"][0]["cell"], 23);
}
