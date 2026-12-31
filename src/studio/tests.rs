use super::*;
use jcc_s19_sim::{catalog::CATALOG, Request as Formation};
use serde_json::{json, Value};
use tiny_http::TestRequest;

const BODY: &str = include_str!("../../examples/duel.json");
fn test_request(path: &str) -> TestRequest {
    TestRequest::new()
        .with_header(Header::from_bytes("Host", "127.0.0.1:19719").unwrap())
        .with_path(path)
}
fn post(path: &str) -> TestRequest {
    test_request(path)
        .with_method(Method::Post)
        .with_header(Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap())
        .with_body(BODY)
}
fn serve_once(request: TestRequest) -> Reply {
    handle(
        &mut request.into(),
        &Assets {
            port: 19719,
            page: page().into_bytes(),
            bootstrap: api::bootstrap().unwrap(),
        },
    )
}
fn run(command: &str, value: Value) -> Value {
    serde_json::from_slice(&api::dispatch(command, &serde_json::to_vec(&value).unwrap()).unwrap())
        .unwrap()
}

#[test]
fn html_contains_all_local_modules_and_a_matching_catalog() {
    let Reply(200, HTML, html) = serve_once(test_request("/")) else {
        panic!("editor not served")
    };
    let html = String::from_utf8(html).unwrap();
    assert!(!html.contains("/*__") && !html.contains("<script src"));
    for name in ["editorPage", "renderReplay", "renderLab", "renderActual"] {
        assert!(html.contains(name));
    }
    let Reply(200, JSON, bootstrap) = serve_once(test_request("/api/v1/bootstrap")) else {
        panic!("catalog not served")
    };
    let info: Value = serde_json::from_slice(&bootstrap).unwrap();
    assert_eq!(
        info["catalog"]["items"].as_array().unwrap().len(),
        CATALOG.items.len()
    );
    assert_eq!(info["grid"]["cells"].as_array().unwrap().len(), 56);
    for preset in info["presets"].as_array().unwrap() {
        let draft = run("preview", preset["request"].clone());
        let opening = run("check", preset["request"].clone());
        assert_eq!(draft[0]["members"], opening["board"]);
        assert_eq!(draft[1]["members"], opening["opponent"]);
        assert_eq!(draft[0]["traits"], opening["board_traits"]);
        assert_eq!(draft[1]["traits"], opening["opponent_traits"]);
    }
    for p in ["jcc-19.4", "tft-19.1c"] {
        for h in &CATALOG.heroes {
            assert_eq!(info["stats"][p][h.key]["key"], h.key);
        }
    }
}

#[test]
fn local_http_matches_library_output() {
    let req: Formation = serde_json::from_str(BODY).unwrap();
    let opening = req.prepare().unwrap();
    let Reply(200, JSON, replay) = serve_once(post("/api/v1/replay")) else {
        panic!("replay failed")
    };
    assert_eq!(
        replay,
        serde_json::to_vec(&opening.simulate(req.seed, true).unwrap()).unwrap()
    );
    let plain = run("run", json!(req));
    assert!(plain.get("replay").is_none());
    let sample = run("sample", json!({"request":req,"runs":3}));
    let pair = run("compare", json!({"before":req,"after":req,"runs":3}));
    assert_eq!(pair["before"], sample);
    assert_eq!(pair["after"], sample);
    assert!(pair["first_outcome_change_seed"].is_null());
    let evaluation = run(
        "evaluate",
        json!({"request":req,"runs":3,"actual":{"outcome":"opponent"}}),
    );
    assert_eq!(evaluation["prediction"], sample);
}
#[test]
fn transport_and_input_errors_are_explicit() {
    let bad_origin = Header::from_bytes("Origin", "http://example.invalid").unwrap();
    assert_eq!(
        serve_once(post("/api/v1/run").with_header(bad_origin)).0,
        403
    );
    assert_eq!(serve_once(test_request("/api/v1/run")).0, 405);
    assert_eq!(serve_once(test_request("/api/v1/unknown")).0, 404);
    assert_eq!(
        serve_once(test_request("/api/v1/run").with_method(Method::Post)).0,
        415
    );
    let reply = serve_once(post("/api/v1/check").with_body("{}"));
    assert_eq!(reply.0, 422);
    assert!(serde_json::from_slice::<Value>(&reply.2).unwrap()["error"].is_string());
    let req: Value = serde_json::from_str(BODY).unwrap();
    for runs in [0, 2001] {
        let input = serde_json::to_vec(&json!({"request":req,"runs":runs})).unwrap();
        assert!(api::dispatch("sample", &input).is_err());
    }
    let different=serde_json::to_vec(&json!({"before":req,"after":{"seed":4,"board":req["board"],"opponent":req["opponent"]},"runs":2})).unwrap();
    assert!(api::dispatch("compare", &different).is_err());
}

#[test]
fn saved_case_sets_use_the_same_report_and_share_a_run_budget() {
    use jcc_s19_sim::evaluation::CaseSet;
    let mut set: CaseSet =
        serde_json::from_str(include_str!("../../examples/validation-set.json")).unwrap();
    let body = serde_json::to_vec(&set).unwrap();
    assert_eq!(
        api::dispatch("evaluate-set", &body).unwrap(),
        serde_json::to_vec(&set.evaluate().unwrap()).unwrap()
    );
    set.cases[1].payload.runs = 2000;
    assert!(api::dispatch("evaluate-set", &serde_json::to_vec(&set).unwrap()).is_err());
    set.cases[1].payload.runs = u32::MAX;
    assert!(api::dispatch("evaluate-set", &serde_json::to_vec(&set).unwrap()).is_err());
}

#[test]
fn optimize_http_preserves_seed_budget_and_rejects_foreign_locks() {
    let req: Formation = serde_json::from_str(BODY).unwrap();
    let result = run(
        "optimize",
        json!({"request":req,"settings":{"effort":"quick","protect":0}}),
    );
    assert_eq!(result["unique_candidates"], 27);
    assert_eq!(result["budget"]["validation_runs"], 48);
    for settings in [
        json!({"locked":[1]}),
        json!({"effort":"unbounded"}),
        json!({"invalid":1}),
    ] {
        assert!(api::dispatch(
            "optimize",
            json!({"request":req,"settings":settings})
                .to_string()
                .as_bytes()
        )
        .is_err());
    }
}
