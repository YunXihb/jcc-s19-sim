//! JSON boundary shared by the local workbench and offline analysis clients.
//! This module never reads paths or starts child processes.
use jcc_s19_sim::{
    board,
    catalog::CATALOG,
    evaluation::{Case, CaseSet},
    optimization::Settings,
    report::STEP_MS,
    Request, Ruleset,
};
use s19sim::rules::Role;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};

const MAX_RUNS: u32 = 2000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sample {
    request: Request,
    runs: u32,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Optimize {
    request: Request,
    #[serde(default)]
    settings: Settings,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    before: Request,
    after: Request,
    runs: u32,
}

fn check_count(runs: u32) -> Result<(), String> {
    if !(1..=MAX_RUNS).contains(&runs) {
        return Err(format!("工作台每次可推演 1 至 {MAX_RUNS} 局"));
    }
    Ok(())
}

fn parse<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, String> {
    serde_json::from_slice(bytes).map_err(|e| format!("输入格式有误，{e}"))
}
fn encode(value: &impl Serialize) -> Result<Vec<u8>, String> {
    serde_json::to_vec(value).map_err(|e| e.to_string())
}

pub(super) fn bootstrap() -> Result<Vec<u8>, String> {
    let stats = |profile: Ruleset| {
        profile
            .units()
            .iter()
            .map(|u| {
                let role = match u.role {
                    Role::Tank => "坦克",
                    Role::Fighter => "战士",
                    Role::Caster => "术师",
                    Role::Assassin => "刺客",
                    Role::Specialist => "专家",
                    Role::Marksman => "射手",
                };
                json!({
                    "key":u.key, "cost":u.cost,"role":role,"hp":u.hp,"ad":u.ad,
                    "armor":u.armor,"resist":u.resist,"speed":u.speed,
                    "speed_by_star":([0,1,2].map(|tier|profile.unit_at(u.key,tier).speed)),
                    "reach":u.reach,"start":u.start,"cap":u.cap
                })
            })
            .collect::<Vec<_>>()
    };
    let presets = [
        (
            "标准对局 · 8v8",
            include_bytes!("../../examples/8v8.json").as_slice(),
        ),
        (
            "仅烬带装 · 8v8",
            include_bytes!("../../examples/8v8-jhin.json").as_slice(),
        ),
        (
            "裸装对局 · 8v8",
            include_bytes!("../../examples/8v8-bare.json").as_slice(),
        ),
        (
            "前后排 · 2v2",
            include_bytes!("../../examples/2v2.json").as_slice(),
        ),
        (
            "直线命中 · 1v2",
            include_bytes!("../../examples/line.json").as_slice(),
        ),
        (
            "突刺落点 · 1v1",
            include_bytes!("../../examples/duel.json").as_slice(),
        ),
    ]
    .into_iter()
    .map(|(name, data)| {
        let request: Request = parse(data)?;
        request.prepare()?;
        Ok(json!({"name":name,"request":request}))
    })
    .collect::<Result<Vec<Value>, String>>()?;
    let observations: Value = parse(include_bytes!("../../data/observations.json"))?;
    let observed_set: CaseSet = parse(include_bytes!("../../examples/observed-set.json"))?;
    let timed_case: Case = parse(include_bytes!("../../examples/observed-timed.json"))?;
    encode(&json!({
        "calibration":jcc_s19_sim::calibration(),
        "observations":observations,"observed_set":observed_set,
        "timed_case":timed_case, "timed_items":jcc_s19_sim::timed::choices(),
        "max_ticks":s19sim::combat::LIMIT,
        "schema":"jcc-studio/1", "version":env!("CARGO_PKG_VERSION"),
        "tick_ms":STEP_MS, "max_runs":MAX_RUNS,
        "catalog":&*CATALOG, "augments":super::augments::CHOICES,
        "stats":{"jcc-19.4":stats(Ruleset::Jcc),"tft-19.1c":stats(Ruleset::Tft)},
        "grid":board::grid(80.)?, "presets":presets,
    }))
}

pub(super) const COMMANDS: &[&str] = &[
    "preview",
    "check",
    "run",
    "replay",
    "sample",
    "compare",
    "optimize",
    "evaluate",
    "evaluate-set",
];

pub(super) fn dispatch(command: &str, bytes: &[u8]) -> Result<Vec<u8>, String> {
    match command {
        "preview" => encode(&parse::<Request>(bytes)?.preview()?),
        "check" | "run" | "replay" => {
            let request: Request = parse(bytes)?;
            let prepared = request.prepare()?;
            if command == "check" {
                encode(&prepared.opening())
            } else {
                encode(&prepared.simulate(request.seed, command == "replay" || request.review)?)
            }
        }
        "sample" => {
            let input: Sample = parse(bytes)?;
            check_count(input.runs)?;
            let prepared = input.request.prepare()?;
            encode(&prepared.sample(input.runs)?)
        }
        "optimize" => {
            let input: Optimize = parse(bytes)?;
            encode(&input.request.prepare()?.optimize(&input.settings)?)
        }
        "compare" => {
            let input: Pair = parse(bytes)?;
            check_count(input.runs)?;
            let a = input.before.prepare()?;
            let b = input.after.prepare()?;
            encode(&a.compare(&b, input.runs)?)
        }
        "evaluate-set" => {
            let cases: CaseSet = parse(bytes)?;
            if cases.total_runs() > u64::from(MAX_RUNS) {
                return Err(format!(
                    "工作台一次复测最多 {MAX_RUNS} 局，请分组或使用 evaluate-set 命令"
                ));
            }
            encode(&cases.evaluate()?)
        }
        "evaluate" => {
            let case: Case = parse(bytes)?;
            check_count(case.runs)?;
            let prepared = case.request.prepare()?;
            encode(&prepared.evaluate(case.runs, &case.actual)?)
        }
        _ => Err("未知命令".into()),
    }
}
