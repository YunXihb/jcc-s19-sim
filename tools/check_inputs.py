#!/usr/bin/env python3
"""Probe ADR-004 inputs. Missing proposed fields are gaps, never passing features."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import urllib.error
import urllib.request

from check_studio import ROOT, temporary_studio

FIXTURE = ROOT / "tests/fixtures/opening-conditions.json"
NEEDS_HISTORY = {
    "comeback_story", "deathbringer", "early_learnings", "forever_burning_brighter",
    "gathering_storm", "investment_strategy", "investment_strategy_ii",
    "pain_into_passion", "we_stick_together",
}


def client(url):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def call(method, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url + "api/v1/" + method, data=data,
                                     headers={"Content-Type": "application/json"})
        try:
            with opener.open(req, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code != 422:
                raise
            return {"error": json.load(error)["error"]}

    return call


def variant(case, key):
    body = deepcopy(case["request"])
    value = case[key]
    if value is None:
        return body
    obj = body
    *path, leaf = case["field"].split(".")
    for part in path:
        obj = obj[int(part)] if isinstance(obj, list) else obj.setdefault(part, {})
    obj[leaf] = value
    return body


def aggregate(call, body, start, count):
    result = dict(wins=0, draws=0, duration_ms_sum=0, first_hp_sum=0)
    for seed in range(start, start + count):
        report = call("run", dict(body, seed=seed))
        if "error" in report:
            raise ValueError(f"合法开局在种子 {seed} 运行失败 {report['error']}")
        result["wins"] += report["outcome"] == "board"
        result["draws"] += report["outcome"] in ("double_ko", "timeout")
        result["duration_ms_sum"] += report["duration_ms"]
        result["first_hp_sum"] += report["scores"][0]["hp"]
    return result


def probe_case(call, case, start, count):
    row = {k: case[k] for k in ("id", "title", "task", "field")}
    bodies = [variant(case, key) for key in ("control", "treatment")]
    reasons = []
    for body in bodies:
        reply = call("check", body)
        if "error" in reply:
            reasons.append(reply["error"])
    if reasons:
        # Only tolerate the documented absence of a proposed input. A different
        # failure (e.g. a renamed hero) must surface as a regression.
        fields = [case["field"].split(".")[-1]]
        if case["id"] == "investment_strategy":
            fields.append("history")
        if not all(any(f"unknown field `{part}`" in s for part in fields) for s in reasons):
            raise ValueError(f"{case['id']} 出现新的错误 {reasons}")
        legacy = call("check", case["request"])
        if "error" in legacy:
            if case["id"] != "investment_strategy" or "prior augment counters" not in legacy["error"]:
                raise ValueError(f"{case['id']} 旧开局被拒绝 {legacy['error']}")
        else:
            measured = aggregate(call, case["request"], start, count)
            if measured != case["baseline"][0]:
                raise ValueError(f"{case['id']} 默认组漂移 {measured}")
        return dict(row, status="open", reason=reasons[0].split(", expected")[0])
    measured = [aggregate(call, b, start, count) for b in bodies]
    if measured != case["baseline"]:
        raise ValueError(f"{case['id']} 开局已接受但对照偏离内核基线 {measured}")
    return dict(row, status="verified", groups=measured)


def probe(call):
    labels = call("bootstrap")["augments"]
    if len(set(labels)) != len(labels) or len(labels) < 102 or not NEEDS_HISTORY <= set(labels):
        raise ValueError("工作台选项缺失或有重复")
    base = json.loads((ROOT / "examples/8v8.json").read_bytes())
    rejected = {}
    for tag in labels:
        result = call("run", dict(base, board_options={"level": 8}, augments=[tag]))
        if "error" in result:
            if tag not in NEEDS_HISTORY or not any(
                s in result["error"] for s in ["prior augment counters", "requires a valid group index"]
            ):
                raise ValueError(f"{tag} 在等级 8 开局出现未登记错误 {result['error']}")
            rejected[tag] = result["error"]
    missing = NEEDS_HISTORY.difference(rejected)
    if missing:
        raise ValueError(f"缺少历史仍能运行，请核对默认值和输入约定 {sorted(missing)}")
    data = json.loads(FIXTURE.read_bytes())
    if data["runs"] < 1 or not data["cases"]:
        raise ValueError("没有可复测的战前对照")
    results = [probe_case(call, c, data["first_seed"], data["runs"]) for c in data["cases"]]
    return {"schema": "jcc-input-probe/1", "tags_at_level_8": len(labels),
            "require_more_inputs": rejected, "cases": results,
            "open": [r["id"] for r in results if r["status"] == "open"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=ROOT / "target/release/jcc-s19-sim")
    parser.add_argument("--strict", action="store_true", help="任何尚未接入的提案用例均返回非零")
    args = parser.parse_args()
    with temporary_studio(args.binary.resolve()) as url:
        result = probe(client(url))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if args.strict and result["open"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
