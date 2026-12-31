#!/usr/bin/env python3
"""Run local acceptance checks and keep one evidence directory per invocation."""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
QUICK = ("PLAN", "TOOLS", "RUST", "WEB", "INDEX")
FULL = QUICK + ("FMT", "LINT", "BUILD", "STUDIO", "GAPS", "CAL")
OPTIONAL = {"CATALOG": "source_dir", "REPORTS": "reports", "MEDIA": "media"}
SCHEMA = "jcc-verify/1"
PLAN_FIELDS = ("id", "title", "goal", "priority", "role", "depends_on", "paths",
               "decisions", "checks", "steps", "acceptance")


def utc():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def task_digest(task):
    spec = {key: task[key] for key in PLAN_FIELDS}
    return digest(json.dumps(spec, sort_keys=True).encode())


def source_files(root):
    """Include uncommitted source. Keep mutable ledgers, logs, reports and media out."""
    roots = ["AGENTS.md", "README.md", "开发方案.md", "Cargo.toml", "Cargo.lock",
             "启动工作台.command", ".gitignore"]
    paths = [root / name for name in roots]
    for directory in ("src", "crates", "web", "data", "tests", "tools", "docs", "examples"):
        for path in sorted((root / directory).rglob("*")):
            parts = path.relative_to(root).parts
            if any(x.startswith(".") or x in ("__pycache__", "target", "node_modules") for x in parts):
                continue
            if parts[:2] in (("docs", "任务看板.md"), ("docs", "evidence")):
                continue
            if (
                path.suffix in {".py", ".rs", ".json", ".md", ".csv", ".toml", ".data",
                                ".js", ".html", ".css", ".mjs", ".sh"}
                or path.name == "LICENSE"
                or (parts[:2] == ("web", "portraits") and path.suffix == ".png")
            ):
                paths.append(path)
    for path in paths:
        if path.is_symlink() or not path.is_file() or root not in path.resolve().parents:
            raise ValueError(f"源码文件缺失或路径异常 {path}")
        yield path


def fingerprint(root):
    entries = [(p.relative_to(root).as_posix(), digest(p.read_bytes())) for p in source_files(root)]
    return digest(json.dumps(entries, ensure_ascii=False).encode())


def version(*argv):
    try:
        return subprocess.check_output(argv, text=True, cwd=ROOT, stderr=subprocess.DEVNULL,
                                       timeout=8).strip().splitlines()[0]
    except (OSError, subprocess.SubprocessError, IndexError):
        return None


def commands(args):
    py = sys.executable
    cargo = ["cargo"]
    js = sorted(str(p.relative_to(ROOT)) for p in (ROOT / "tests").glob("*.test.mjs"))
    commands = {
        "PLAN": [py, "tools/work.py", "check"],
        "TOOLS": [py, "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py", "-v"],
        "RUST": cargo + ["test", "--locked", "--workspace"],
        "WEB": ["node", "--test", "--test-reporter=tap", *js],
        "INDEX": ["node", "tools/check_recordings.mjs"],
        "FMT": cargo + ["fmt", "--all", "--", "--check"],
        "LINT": cargo + ["clippy", "--workspace", "--locked", "--all-targets", "--", "-D", "warnings"],
        "BUILD": cargo + ["build", "--locked", "--release"],
        "STUDIO": [py, "tools/check_studio.py"],
        "GAPS": [py, "tools/check_inputs.py"],
        "CAL": [py, "tools/compare_calibration.py"],
    }
    for key, opt in OPTIONAL.items():
        path = getattr(args, opt)
        if path is not None:
            if key == "CATALOG":
                commands[key] = [py, "tools/catalog.py", "--check", "--source-dir", path]
            else:
                commands[key] = ["node", "tools/check_recordings.mjs", "--" + opt, path]
    names = QUICK if args.suite == "quick" else FULL
    return [(key, commands[key]) for key in (*names, *OPTIONAL) if key in commands]


def summary(key, output):
    if key in ("RUST", "WEB", "TOOLS"):
        pattern = {"RUST": r"test result: ok\. (\d+) passed", "WEB": r"^# pass (\d+)",
                   "TOOLS": r"^Ran (\d+) tests?"}[key]
        count = sum(map(int, re.findall(pattern, output, re.MULTILINE)))
        if not count:
            raise ValueError(f"{key} 没有执行通过的测试")
        return {"passed": count}
    if key in ("INDEX", "MEDIA", "REPORTS", "STUDIO", "GAPS", "CAL"):
        data = json.loads(output)
        if key == "STUDIO":
            return {"profile_presets": len(data["verified"]), "pairs": data["pairs"]}
        if key == "CAL":
            return {"ordinary": data["cases"], "with_post_match": {
                label: {k: case[k] for k in ("total_runs", "comparison", "mean_brier",
                                              "duration_mae_ms", "damage_mae", "health_mae_pp",
                                              "health_match_mae_pp")}
                for label, case in data["including_post_match"].items()
            }}
        if key == "GAPS":
            cases = data["cases"]
            if (not cases or len({c["id"] for c in cases}) != len(cases)
                    or any(c["status"] not in ("verified", "open") for c in cases)
                    or data["open"] != [c["id"] for c in cases if c["status"] == "open"]):
                raise ValueError("战前对照用例缺失、重复或状态不一致")
            return {"tested": data["tags_at_level_8"], "need_context": sorted(data["require_more_inputs"]),
                    "verified": [i["id"] for i in cases if i["status"] == "verified"],
                    "open": {i["id"]: i["task"] for i in cases if i["status"] == "open"}}
        # check_recordings counts measured *rounds*. Each clip can cover many rounds.
        if key != "INDEX" and (data["clips"] < 1 or data["rounds"] < 1 or data["frames"] < 1
                               or data["measured"] != data["rounds"]):
            raise ValueError("缺少指定的录播测量")
        return data
    return {}


def snapshot_hashes(root, source):
    notes = (root / "docs/校准与实测.md").read_text(encoding="utf-8")
    result = {}
    for file in ("chess.js", "equip.js", "job.js", "race.js"):
        value = digest((source / file).read_bytes())
        if f"/{file}) | `{value}`" not in notes:
            raise ValueError(f"{file} 版本与数值来源记录不符")
        result[file] = value
    return result


def execute(key, argv, folder):
    """No shell evaluation or commands supplied by the plan."""
    public = ["python3" if s == sys.executable else s for s in argv]
    if key in OPTIONAL:
        public[-1] = "<" + OPTIONAL[key] + ">"
    entry = {"id": key, "command": shlex.join(public), "started_at": utc(), "status": "failed"}
    start = time.monotonic()
    log = folder / (key + ".log")
    with log.open("wb") as out:
        try:
            if key == "CATALOG":
                entry["source_files"] = snapshot_hashes(ROOT, Path(argv[-1]))
            # Always use the executable belonging to this working directory.
            env = dict(os.environ, CARGO_TARGET_DIR=str(ROOT / "target"), CARGO_TERM_COLOR="never",
                       NO_COLOR="1", PYTHONDONTWRITEBYTECODE="1")
            result = subprocess.run(argv, cwd=ROOT, stdout=out, stderr=subprocess.STDOUT, env=env,
                                    timeout=1800 if key == "MEDIA" else 600)
            entry["exit"] = result.returncode
        except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
            out.write(str(exc).encode())
            entry["exit"] = None
    raw = log.read_bytes()
    entry.update(log_sha256=digest(raw), elapsed_ms=round((time.monotonic() - start) * 1000))
    if entry["exit"] == 0:
        try:
            details = summary(key, raw.decode())
            entry.update(status="open" if details.get("open") else "passed", summary=details)
        except (ValueError, KeyError, TypeError) as exc:
            entry["error"] = str(exc)
    return entry


def validate_report(report, task, root, logs=None):
    """Historic reports must remain coherent. Finishing also requires current inputs and logs."""
    if report.get("schema") != SCHEMA or report.get("status") not in ("passed", "with_gaps"):
        raise ValueError("不能用失败、未结束或版本不符的报告验收")
    if report["plans"].get(task["id"]) != task_digest(task):
        raise ValueError(f"{task['id']} 验收条件已变化，请重新验证")
    if logs is not None and report["source_sha256"] != fingerprint(root):
        raise ValueError("报告和当前源码不一致，请重新运行验证")
    required = {"quick": QUICK, "full": FULL}.get(report.get("suite"))
    if not required or not report.get("finished_at"):
        raise ValueError("验收缺少验证范围或完成时间")
    seen = set()
    has_gaps = False
    for item in report["checks"]:
        key = item["id"]
        if key not in (*FULL, *OPTIONAL) or key in seen:
            raise ValueError(f"报告检查项无效 {key}")
        seen.add(key)
        if item.get("exit") != 0 or item.get("status") not in ("passed", "open"):
            raise ValueError(f"检查未通过 {key}")
        if logs is not None:
            raw = (logs / (key + ".log")).read_bytes()
            if digest(raw) != item["log_sha256"] or summary(key, raw.decode()) != item["summary"]:
                raise ValueError(f"{key} 验证日志或结果摘要不一致")
        if key == "GAPS":
            gaps = item["summary"]["open"]
            has_gaps = bool(gaps)
            if task["id"] in gaps.values():
                raise ValueError(f"{task['id']} 还有未验证的输入用例")
        if (item["status"] == "open") != (key == "GAPS" and has_gaps):
            raise ValueError(f"{key} 检查状态不一致")
    if has_gaps != (report["status"] == "with_gaps"):
        raise ValueError("已知缺口与验收状态不一致")
    missing = set(task["checks"]).union(required) - seen
    if missing:
        raise ValueError(f"缺少验收项 {sorted(missing)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suite", choices=("quick", "full"), nargs="?", default="quick")
    for opt in OPTIONAL.values():
        parser.add_argument("--" + opt.replace("_", "-"), type=lambda p: str(Path(p).resolve()))
    args = parser.parse_args()
    base = ROOT / "out/verify"
    base.mkdir(exist_ok=True, parents=True)
    folder = Path(tempfile.mkdtemp(prefix=utc().replace(":", "") + "-", dir=base))
    target = folder / "report.json"
    print("证据目录", folder.relative_to(ROOT), flush=True)
    state = json.loads((ROOT / "harness-tasks.json").read_bytes())
    report = dict(schema=SCHEMA, suite=args.suite, started_at=utc(), status="running",
                  git_head=version("git", "rev-parse", "HEAD") if (ROOT / ".git").exists() else None,
                  versions={"node": version("node", "--version"), "python": sys.version.split()[0],
                            "cargo": version("cargo", "--version"), "rustc": version("rustc", "--version")},
                  source_sha256=fingerprint(ROOT), plans={t["id"]: task_digest(t) for t in state["tasks"]},
                  checks=[])

    def write():
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(target)

    write()
    for key, argv in commands(args):
        print(key, end=" ", flush=True)
        row = execute(key, argv, folder)
        report["checks"].append(row)
        write()
        facts = row.get("summary", {})
        print(row["status"], str(row["elapsed_ms"]) + "ms", facts.get("passed", ""),
              ", ".join(facts.get("open", {})), flush=True)
        if row["status"] == "failed":
            print(row.get("error", ""), (folder / (key + ".log")).read_text(errors="replace")[-1400:],
                  file=sys.stderr)
            report["status"] = "failed"
            break
    else:
        report["status"] = ("with_gaps" if any(t["status"] == "open" for t in report["checks"])
                            else "passed")
        if fingerprint(ROOT) != report["source_sha256"]:
            report["status"] = "changed"
            print("测试过程中源码发生变化，需复测", file=sys.stderr)
    report["finished_at"] = utc()
    write()
    print(report["status"], target.relative_to(ROOT))
    return int(report["status"] not in ("passed", "with_gaps"))


if __name__ == "__main__":
    raise SystemExit(main())
