#!/usr/bin/env python3
"""Exercise the compiled local server, CLI and replay ledger on the same inputs.
Run after cargo build --release --locked. No game, browser or network access needed.
"""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import re
import shutil
import subprocess
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples"


def example(name):
    return json.loads((EXAMPLES / (name + ".json")).read_bytes())


def check(actual, expected, context):
    if actual != expected:
        raise RuntimeError(f"{context} 不一致")


def verify(binary, url):
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def api(method, body=None):
        request = urllib.request.Request(
            url + "api/v1/" + method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Content-Type": "application/json"},
        )
        with client.open(request, timeout=60) as response:
            return json.load(response)

    def cli(method, body, *extra):
        raw = subprocess.check_output(
            [binary, method, "-", *extra], input=json.dumps(body).encode(), timeout=60
        )
        return json.loads(raw)

    with client.open(url, timeout=10) as response:
        page=response.read().decode()
        if "阵容编辑" not in page:
            raise RuntimeError("工作台页面缺失")
    script = re.search(r'<script type="module">(.*?)</script>', page, re.S)
    if not script:
        raise RuntimeError("缺少工作台模块")
    if shutil.which("node"):
        subprocess.run(["node", "--check", "--input-type=module"], input=script.group(1).encode(), check=True)
        with client.open(url + "grid", timeout=10) as response:
            grid_page = response.read()
        local_page = subprocess.check_output(
            ["node", "--input-type=module", "-e",
             "import { buildGridConverter } from './tools/build_grid_converter.mjs';"
             "process.stdout.write(buildGridConverter());"],
            cwd=ROOT, timeout=20,
        )
        check(grid_page, local_page, "独立录像转换页与服务内置版本")
        for document in (page, grid_page.decode()):
            for token in ("本机图标库", "IconCatalog", "LocalIcons", "data:image/svg+xml,"):
                if token not in document:
                    raise RuntimeError(f"页面缺少本地图标模块或页签标记 {token}")
    info = api("bootstrap")
    check(info["schema"], "jcc-studio/1", "接口版本")
    check(len(info["grid"]["cells"]), 56, "格位总数")
    check(set(info["stats"]), {"jcc-19.4", "tft-19.1c"}, "规则集")
    catalog = json.loads(subprocess.check_output([binary, "catalog"], timeout=10))
    check(info["calibration"], catalog["calibration"], "校准参数")
    check(info["calibration"]["patches"], catalog["panel_changes"], "面板兼容字段")
    check(info["stats"]["jcc-19.4"][55]["speed_by_star"], [84, 84, 104], "三星烬攻速")
    check(info["stats"]["tft-19.1c"][55]["speed_by_star"], [84, 84, 84], "对照组烬攻速")
    check(info["observations"], json.loads((ROOT / "data/observations.json").read_bytes()), "实战档案")
    observed = example("observed-set")
    measured = api("evaluate-set", info["observed_set"])
    check(measured, cli("evaluate-set", observed), "录播复测")
    check(measured["damage_mae"]["count"], 9, "录播复测有效伤害")
    timed = info["timed_case"]
    evaluation = api("evaluate", timed)
    check(evaluation, cli("evaluate", example("observed-timed")), "穿装复盘")
    check(len(evaluation["health"]), 46, "穿装血条观测")
    check(measured["health_mae_pp"]["count"], 89, "普通开局血条观测")
    check(evaluation["prediction"], api("sample", {
        "request": timed["request"], "runs": timed["runs"]
    }), "读血条不改变预测")
    check(len(info["timed_items"]), 11, "中途穿装选项")
    changes = api("replay", timed["request"])["replay"]["equipment"]
    check(changes, [{"tick": 6, "actor": 1, "item": 1002},
                    {"tick": 50, "actor": 0, "item": 1006}], "穿装日志")
    batch = {"cases": observed["cases"] + [{"name": "穿装", "payload": timed}]}
    combined = api("evaluate-set", batch)
    check(combined, cli("evaluate-set", batch), "含穿装的复测")
    check(combined["health_mae_pp"]["count"], 135, "批量血条观测数")
    check(combined["health_match_mae_pp"]["count"], 5, "独立血量对照回合")
    comparison = combined["comparison"]
    check(comparison["matches"], len(batch["cases"]), "独立复测回合数")
    check(comparison["scheduled_matches"], 1, "穿装回合数")
    check(comparison["even_brier"], 0.5, "双方各半参照")
    check(comparison["majority_correct"],
          sum(row["outcome"] == row["majority"] for row in combined["results"]), "多数结果")
    for star, group in [(True, False), (False, True), (True, True)]:
        trial = dict(timed["request"], kennen_block={
            "use_star_tooltip": star, "share_seraphine_channel": group,
        })
        check(api("replay", trial), cli("replay", trial), "可选减伤实验")
    for r in info["observations"]["rounds"]:
        if "case" in r:
            payload = info["observed_set"]["cases"][r["case"]]["payload"]
            check(api("evaluate", payload), cli("evaluate", payload), r["stage"] + " 单场实测")
            check(r["outcome"], payload["actual"]["outcome"], "实测胜负")
    if not info["presets"]:
        raise RuntimeError("缺少工作台预设")

    results = []
    for preset in info["presets"]:
        for profile in info["stats"]:
            label = f"{preset['name']} · {profile}"
            request = dict(preset["request"], profile=profile)
            draft = api("preview", request)
            opening = api("check", request)
            for i, side in enumerate(["board", "opponent"]):
                check(draft[i]["members"], opening[side], label + " 阵容")
                check(draft[i]["traits"], opening[side + "_traits"], label + " 羁绊")
            run = api("run", request)
            report = api("replay", request)
            check(run, cli("run", request), label + " 战报")
            check(report, cli("replay", request), label + " 回放")
            check(run["scores"], report["scores"], label + " 终局统计")
            check(run["outcome"], report["outcome"], label + " 胜负")
            frames = report["replay"]["frames"]
            hits = report["replay"]["hits"]
            check((len(frames) - 1) * info["tick_ms"], run["duration_ms"], label + " 时长")
            for i, score in enumerate(run["scores"]):
                check(frames[-1]["actors"][i]["hp"], score["hp"], label + " 余血")
                damage = sum(h["hp_lost"] + h["absorbed"] for h in hits if h["source"] == i)
                check(damage, score["damage"], label + f" 实例 {i} 输出")
            batch = api("sample", {"request": request, "runs": 12})
            check(batch, cli("sample", request, "12"), label + " 多局统计")
            results.append({
                "name": preset["name"], "profile": profile, "outcome": run["outcome"],
                "duration_ms": run["duration_ms"], "frames": len(frames), "hits": len(hits),
            })

    for suffix in ("", "-set"):
        observations = example("validation" + suffix)
        method = "evaluate" + suffix
        check(api(method, observations), cli(method, observations), method)

    target = example("2v2")
    quick = api("optimize", {"request":target,"settings":{"effort":"quick"}})
    check(quick,cli("optimize",target,"quick"),"自动站位")
    check(quick["unique_candidates"],53,"空格和可交换格总数")
    before, after = example("8v8-jhin"), example("8v8")
    n = 1000
    pair = api("compare", {"before": before, "after": after, "runs": n})
    right = EXAMPLES / "8v8.json"
    check(pair, cli("compare", before, right, str(n)), "配对试验")
    check(sum(map(sum, pair["transitions"])), n, "配对局数")
    for i, row in enumerate(pair["first_seed_by_transition"]):
        for j, seed in enumerate(row):
            check(seed is None, pair["transitions"][i][j] == 0, "矩阵样例")
            if seed is not None:
                for k, request in ((i, before), (j, after)):
                    replay = api("replay", dict(request, seed=seed))
                    check(replay["outcome"], pair["outcome_order"][k], f"种子 {seed} 回放")
    return {
        "observed": {k: v for k, v in measured.items() if k != "results"},
        "observed_with_timing": {k: v for k, v in combined.items() if k != "results"},
        "verified": results, "pairs": n, "outcome_order": pair["outcome_order"],
        "transitions": pair["transitions"], "first_seeds": pair["first_seed_by_transition"],
    }


@contextmanager
def temporary_studio(binary):
    with subprocess.Popen([binary, "serve", "0"], stderr=subprocess.PIPE, text=True) as server:
        try:
            line = server.stderr.readline()
            address = re.search(r"http://127\.0\.0\.1:\d+/", line)
            if not address:
                raise RuntimeError("工作台启动失败 " + line)
            yield address.group()
        finally:
            # Only stop our temporary child. Leave any interactive studio running.
            server.terminate()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=ROOT / "target/release/jcc-s19-sim")
    binary = parser.parse_args().binary.resolve()
    with temporary_studio(binary) as url:
        result = verify(binary, url)
        print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
