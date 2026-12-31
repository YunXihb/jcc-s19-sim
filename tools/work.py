#!/usr/bin/env python3
"""Shared task ledger. Commands never commit, push or remove working tree files."""
import argparse
from contextlib import contextmanager
import datetime as dt
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sys

from verify import (ROOT, FULL, OPTIONAL, PLAN_FIELDS, digest,
                    utc, validate_report, version)

STATE = "harness-tasks.json"
LOG = "harness-progress.txt"
BOARD = "docs/任务看板.md"
PRIORITY = ("P0", "P1", "P2")
LEASE_HOURS = 4


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read(p):
    return json.loads(p.read_bytes())


def encode(value):
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def timestamp(text):
    require(isinstance(text, str) and text.endswith("Z"), f"需要 UTC 时间 {text}")
    return dt.datetime.fromisoformat(text[:-1] + "+00:00")


def renew(now):
    return (timestamp(now) + dt.timedelta(hours=LEASE_HOURS)).strftime("%Y-%m-%dT%H:%M:%SZ")


def path_at(root, ref):
    require(isinstance(ref, str) and ref.strip() and not re.search(r"[|#\r\n\\]", ref), f"路径无效 {ref}")
    name = ref
    path = (root / name).resolve()
    require(root in path.parents and path == root / name and name == PurePosixPath(name).as_posix()
            and (name == ".gitignore" or not any(s.startswith(".") for s in PurePosixPath(name).parts))
            and not PurePosixPath(name).is_absolute()
            and PurePosixPath(name).parts[0].casefold() not in ("out", "output", "target"),
            f"仅接受仓库内可交接路径 {ref}")
    return path


def overlap(a, b):
    x, y = Path(a.casefold()), Path(b.casefold())
    return x == y or x in y.parents or y in x.parents


def blockers(task, by_id):
    result = [i for i in task["depends_on"] if by_id[i]["status"] != "completed"]
    for key, other in by_id.items():
        if key == task["id"] or key in result or other["status"] != "in_progress":
            continue
        if any(overlap(a, b) for a in task["paths"] for b in other["paths"]):
            result.append(key + " 占用路径")
    return result


def validate(data, root, *, verify_files=True):
    require(data["version"] == 2 and data["session_config"]["concurrency_mode"] == "concurrent",
            "不支持的任务账本版本或协作模式")
    tasks = data["tasks"]
    by_id = {t["id"]: t for t in tasks}
    require(tasks and len(by_id) == len(tasks), "任务为空或有重复编号")
    goals = (root / "docs/项目目标.md").read_text(encoding="utf-8")
    for key, t in by_id.items():
        require(re.fullmatch(r"[A-Z]{2,10}-\d{2,4}", key), f"编号无效 {key}")
        for field in PLAN_FIELDS:
            require(t.get(field) or (field == "depends_on" and t.get(field) == []), f"{key} 缺 {field}")
        for field in ("title", "role", "acceptance", "goal"):
            text = t[field]
            require(isinstance(text, str) and text.strip() and not re.search(r"[|\r\n]", text),
                    f"{key} 字段无效 {field}")
        for field in ("depends_on", "paths", "decisions", "checks", "steps"):
            rows = t[field]
            require(isinstance(rows, list) and all(isinstance(x, str) and x.strip() for x in rows)
                    and len(set(rows)) == len(rows), f"{key} 列表错误或重复 {field}")
        require(t["priority"] in PRIORITY and t["status"] in ("pending", "in_progress", "completed"),
                f"{key} 优先级或状态错误")
        require(f"## {t['goal']} " in goals, f"{key} 未知目标 {t['goal']}")
        require(set(t["checks"]) <= set((*FULL, *OPTIONAL)), f"{key} 未知检查项")
        for dep in t["depends_on"]:
            require(dep in by_id, f"{key} 依赖不存在 {dep}")
        for decision in t["decisions"]:
            require(re.fullmatch(r"ADR-\d{3}", decision) and
                    (root / "docs/decisions" / (decision + ".md")).is_file(), f"{key} 决策不存在 {decision}")
        for path in t["paths"]:
            require("#" not in path and "*" not in path and path_at(root, path).parent.is_dir(),
                    f"{key} 声明具体文件或目录 {path}")
        active = t["status"] == "in_progress"
        require(bool(t.get("claimed_by")) == active and bool(t.get("lease_expires_at")) == active,
                f"{key} 认领状态不一致")
        if active:
            timestamp(t["lease_expires_at"])
        checkpoints = t["checkpoints"]
        require(len(checkpoints) <= len(t["steps"]), f"{key} 检查点过多")
        previous = timestamp(data["created"])
        for n, event in enumerate(checkpoints, 1):
            require(event["step"] == n and event["total"] == len(t["steps"]) and event["by"]
                    and event["description"].strip() and event["evidence"], f"{key} 步骤 {n} 不完整")
            stamp = timestamp(event["timestamp"])
            require(stamp >= previous, f"{key} 步骤时间倒序")
            previous = stamp
            for ref in event["evidence"]:
                p = path_at(root, ref)
                if verify_files and t["status"] == "completed":
                    require(p.is_file(), f"{key} 证据缺失 {ref}")
        if t["status"] == "completed":
            require(len(checkpoints) == len(t["steps"]) and t.get("result") and t.get("completed_by")
                    and timestamp(t["completed_at"]) >= previous, f"{key} 验收记录不完整")
            require(t["report"] == f"docs/evidence/{key}.json", f"{key} 验收路径错误")
            proof = path_at(root, t["report"])
            if verify_files:
                require(digest(proof.read_bytes()) == t["report_sha256"], f"{key} 存档报告已变化")
                validate_report(read(proof), t, root)
        else:
            require(not t.get("report") and not t.get("completed_at"), f"{key} 未完成却有验收凭证")

    done = set()

    def visit(key, chain):
        require(key not in chain, "循环依赖 " + " → ".join(chain + [key]))
        if key not in done:
            for dep in by_id[key]["depends_on"]:
                visit(dep, chain + [key])
            done.add(key)

    for key, t in by_id.items():
        visit(key, [])
        if t["status"] != "pending":
            require(all(by_id[d]["status"] == "completed" for d in t["depends_on"]), f"{key} 前置未完成")
        if t["status"] == "in_progress":
            require(not blockers(t, by_id), f"{key} 写入路径冲突")
    return by_id


def status(t, tasks, now=None):
    if t["status"] == "completed":
        return "已验收"
    if t["status"] == "in_progress":
        expired = now and timestamp(t["lease_expires_at"]) <= timestamp(now)
        return ("待接管 " if expired else "进行中 ") + t["claimed_by"]
    pending = blockers(t, tasks)
    if pending:
        return "等待 " + "、".join(pending)
    if t.get("hold"):
        return "受阻"
    return "可认领"


def render(tasks):
    lines = [
        "# AlphaJCC 任务看板", "",
        "[目标](项目目标.md) · [测试](测试计划.md) · [决策](decisions/README.md) · "
        "[交接](多Agent协作.md) · [历史](../harness-progress.txt)", "",
        "本页由 `python3 tools/work.py board` 生成。任务文件是状态来源。"
        "用 `python3 tools/work.py status` 查看实时租约和路径冲突。每行的角色是建议分工。", "",
        "| 编号 | 优先级 | 任务 | 角色 | 进度 | 状态 | 前置任务 |",
        "|---|---|---|---|---|---|---|",
    ]
    for k, t in tasks.items():
        fields = (f"[{k}](#{k.lower()})", t["priority"], t["title"], t["role"],
                  f"{len(t['checkpoints'])}/{len(t['steps'])}", status(t, tasks),
                  "、".join(t["depends_on"]) or "无")
        lines.append("| " + " | ".join(fields) + " |")
    for k, t in tasks.items():
        decisions = "、".join(f"[{d}](decisions/{d}.md)" for d in t["decisions"])
        lines.extend(["", "## " + k, "", f"**{t['title']}** · {t['goal']} · {decisions}", "",
                      "写入范围 " + "、".join(f"`{p}`" for p in t["paths"]), ""])
        for n, text in enumerate(t["steps"], 1):
            progress = t["checkpoints"]
            proof = ""
            if n <= len(progress):
                step = progress[n - 1]
                links = ", ".join(f"[`{p}`](../{p})" for p in step["evidence"])
                proof = f"　{step['by']} · {step['timestamp']} · {step['description']} {links}"
            lines.append(f"- [{'x' if proof else ' '}] {k}/{n}　{text}{proof}")
        lines.extend(["", f"验收　{t['acceptance']}　检查项 {' / '.join(t['checks'])}"])
        if t.get("handoff") and t["status"] != "completed":
            lines.extend(["", "交接　" + t["handoff"]])
        if t.get("report"):
            lines.extend(["", f"[验收证据](../{t['report']}) · {t['completed_by']} · "
                          f"{t['completed_at']} · {t['result']}"])
    return "\n".join(lines) + "\n"


def audit(root, data):
    tasks = validate(data, root)
    require((root / BOARD).read_text(encoding="utf-8") == render(tasks), "看板过期，运行 work.py board")
    log = (root / LOG).read_text(encoding="utf-8").splitlines()
    events = [re.sub(r"^\[([^]]+)\] \[SESSION-\d+\] ", r"\1 ", line) for line in log]
    for key, t in tasks.items():
        if t["status"] == "in_progress":
            start = f"{t['started_at']} Starting [{key}] agent={t['claimed_by']} "
            require(any(row.startswith(start) for row in events), f"日志缺 {key} 认领记录")
        for step in t["checkpoints"]:
            mark = (f"{step['timestamp']} CHECKPOINT [{key}] step={step['step']}/{step['total']} "
                    f"agent={step['by']} {step['description']} " + ",".join(step["evidence"]))
            require(events.count(mark) == 1, f"日志缺失或重复 {mark}")
        if t["status"] == "completed":
            mark = (f"{t['completed_at']} Completed [{key}] agent={t['completed_by']} "
                    f"proof={t['report']} sha256={read(root / t['report'])['source_sha256']} {t['result']}")
            require(events.count(mark) == 1, f"日志缺失或重复 {key} 完成记录")
    for item in read(root / "tests/fixtures/opening-conditions.json")["cases"]:
        require(item["task"] in tasks and "GAPS" in tasks[item["task"]]["checks"],
                "战前用例没有验收任务 " + item["id"])
    for name in ("AGENTS.md", "README.md", "开发方案.md", "docs/测试计划.md",
                 "docs/多Agent协作.md", "docs/项目目标.md", "docs/移植范围.md",
                 *(str(p.relative_to(root)) for p in (root / "docs/decisions").glob("*.md"))):
        path = root / name
        for href in re.findall(r"\]\(([^)]+)\)", path.read_text(encoding="utf-8")):
            if href.startswith(("http:", "https:", "#", "mailto:")):
                continue
            dest = (path.parent / href.split("#")[0]).resolve()
            require(root in dest.parents and dest.exists(), f"{name} 链接失效 {href}")
    return tasks


@contextmanager
def lock(root):
    directory = Path("/tmp") / ("harness-" + digest(os.fsencode(root))[:16] + ".lock")
    try:
        directory.mkdir(mode=0o700)
    except FileExistsError:
        raise ValueError(f"任务表被占用，请重试或核对锁持有进程 {directory}/pid") from None
    pid = directory / "pid"
    try:
        pid.write_text(str(os.getpid()))
        yield
    finally:
        pid.unlink(missing_ok=True)
        directory.rmdir()


def atomic(path, text):
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)


def save(root, data, event, now, session):
    tasks = validate(data, root)
    state = root / STATE
    shutil.copyfile(state, root / (STATE + ".bak"))
    data["last_session"] = now
    atomic(state, encode(data))
    atomic(root / BOARD, render(tasks))
    with (root / LOG).open("a", encoding="utf-8") as log:
        for action in [f"LOCK acquired (pid={os.getpid()})", event, "LOCK released"]:
            print(f"[{now}] [SESSION-{session}] {action}", file=log)


def transition(root, args, now):
    """The caller holds the transaction lock. Validation precedes persistence."""
    data = read(root / STATE)
    tasks = validate(data, root)
    action = args.action
    if action == "board":
        atomic(root / BOARD, render(tasks))
        return "已刷新看板"
    if action == "add":
        task = read(args.spec)
        require(set(task) == set(PLAN_FIELDS), "按模板填写任务规格，不预置执行状态")
        task.update(status="pending", checkpoints=[], attempts=0)
        data["tasks"].append(task)
        event = f"INIT [{task['id']}] agent={args.agent} {task['title']}"
        save(root, data, event, now, data["session_count"])
        return event
    key, agent = args.id, args.agent
    require(key in tasks, f"未知任务 {key}")
    t = tasks[key]
    require(t["status"] != "completed", "已验收的工作保留历史。补充工作请新建关联任务")
    note = args.note.strip()
    require(not re.search(r"[\r\n]", note), "说明须为单行")
    if action == "claim":
        dependencies = blockers(t, tasks)
        require(not dependencies, f"{key} 等待 " + "、".join(dependencies))
        if t["status"] == "in_progress":
            require(timestamp(t["lease_expires_at"]) <= timestamp(now), f"{key} 已被 {t['claimed_by']} 认领")
            require(note, "接管超时任务需要 --note 记录核对情况")
        if t.get("hold"):
            require(note, "解除阻塞需要 --note 说明条件变化")
        data["session_count"] += 1
        head = version("git", "rev-parse", "HEAD") if (ROOT / ".git").exists() else None
        t.update(claimed_by=agent, started_at=now, started_at_commit=head, session=data["session_count"],
                 attempts=t["attempts"] + 1, status="in_progress", lease_expires_at=renew(now))
        t.pop("hold", None)
        event = f"Starting [{key}] agent={agent} base={head or 'snapshot'} {note or t['title']}"
    else:
        require(t["status"] == "in_progress" and t["claimed_by"] == agent, f"{agent} 未持有 {key}")
        require(timestamp(t["lease_expires_at"]) > timestamp(now), "租约过期，请核对检查点后重新认领")
        t["lease_expires_at"] = renew(now)
        if action == "renew":
            event = f"RENEW [{key}] agent={agent} until={t['lease_expires_at']}"
        elif action == "note":
            require(note, "需要说明复现、失败或恢复情况")
            event = f"NOTE [{key}] agent={agent} {note}"
        elif action == "step":
            step, total = args.number, len(t["steps"])
            require(step == len(t["checkpoints"]) + 1 and step <= total, "步骤必须连续且不能重复")
            require(note, "需要说明本步的实测结果")
            for ref in args.evidence:
                require(path_at(ROOT, ref).is_file(), f"当前工作区证据不存在 {ref}")
            t["checkpoints"].append(dict(step=step, total=total, description=note, by=agent,
                                         timestamp=now, evidence=args.evidence))
            event = f"CHECKPOINT [{key}] step={step}/{total} agent={agent} {note} " + ",".join(args.evidence)
        elif action == "release":
            require(note, "交接时说明进展和下一步")
            t.update(status="pending", handoff=note, hold=args.blocked)
            reason = "BLOCKED" if args.blocked else "RELEASE"
            event = f"{reason} [{key}] agent={agent} {note}"
        elif action == "finish":
            require(ROOT == root, "请在公共集成目录内复测并验收")
            require(note and len(t["checkpoints"]) == len(t["steps"]), "需要结果和所有检查点")
            report = read(args.report)
            validate_report(report, t, root, args.report.parent)
            require(timestamp(t["started_at"]) <= timestamp(report["started_at"])
                    <= timestamp(report["finished_at"]) <= timestamp(now), "验收需要认领后新跑的报告")
            proof = f"docs/evidence/{key}.json"
            t.update(status="completed", completed_at=now, completed_by=agent, result=note, report=proof,
                     report_sha256=digest(encode(report).encode()))
            event = f"Completed [{key}] agent={agent} proof={proof} sha256={report['source_sha256']} {note}"
        if t["status"] != "in_progress":
            del t["claimed_by"], t["lease_expires_at"]
        if action == "finish":
            validate(data, root, verify_files=False)
            for checkpoint in t["checkpoints"]:
                for path in checkpoint["evidence"]:
                    require(path_at(root, path).is_file(), f"尚未集成的证据 {path}")
            dest = root / proof
            dest.parent.mkdir(exist_ok=True)
            require(not dest.exists() or read(dest) == report, f"已存在不同的历史报告 {proof}")
            atomic(dest, encode(report))
    save(root, data, event, now, t.get("session", 1))
    return event


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    subs = cli.add_subparsers(dest="action", required=True)
    subs.add_parser("check", help="校验计划、决策、看板、日志与验收记录")
    subs.add_parser("board", help="从任务状态重建 Markdown 看板")
    listing = subs.add_parser("status", help="查看可并行任务及依赖")
    listing.add_argument("--json", action="store_true")
    subs.add_parser("show", help="显示一项任务及证据").add_argument("id")
    for name in ("claim", "step", "note", "renew", "release", "finish", "add"):
        p = subs.add_parser(name)
        p.add_argument("--agent", default=os.environ.get("HARNESS_WORKER_ID"))
        if name == "add":
            p.add_argument("spec", type=Path)
            continue
        p.add_argument("id")
        p.add_argument("--note", default="", required=name in ("step", "note", "release", "finish"))
        if name == "step":
            p.add_argument("number", type=int)
            p.add_argument("--evidence", nargs="+", required=True)
        if name == "release":
            p.add_argument("--blocked", action="store_true")
        if name == "finish":
            p.add_argument("--report", type=Path, required=True)
    return cli


def main():
    args = parser().parse_args()
    try:
        # Local checks always validate this copy, even for an isolated worker.
        shared = Path(os.environ.get("HARNESS_STATE_ROOT", ROOT)).resolve()
        if args.action == "check":
            checked = audit(ROOT, read(ROOT / STATE))
            print(f"规划校验通过 · {len(checked)} 项任务")
        elif args.action in ("status", "show"):
            data = read(shared / STATE)
            tasks = validate(data, shared)
            if args.action == "show":
                print(encode(tasks[args.id]), end="")
            else:
                ordered = sorted(tasks.values(), key=lambda t: (t["priority"], t["id"]))
                slots = [dict(id=t["id"], title=t["title"], priority=t["priority"],
                              state=status(t, tasks, utc()), next_step=len(t["checkpoints"]) + 1
                              if t["status"] != "completed" else None) for t in ordered]
                if args.json:
                    print(encode(slots), end="")
                else:
                    for row in slots:
                        print(row["priority"], row["id"].ljust(10), row["state"], row["title"])
        else:
            if args.action != "board":
                require(re.fullmatch(r"[\w.-]{1,64}", args.agent or ""), "用 --agent 指定稳定的成员名")
            with lock(shared):
                print(transition(shared, args, utc()))
        return 0
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError) as error:
        print("任务检查失败", error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
