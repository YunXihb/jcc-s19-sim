"""Exercise coordination in disposable workspaces, never the user's actual task state."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

TOOLS = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS))
import verify
import work
import handoff


def spec(key="DEV-01", path="src", deps=()):
    return dict(id=key, title="本地测试", goal="G1", priority="P0", role="验收",
                depends_on=list(deps), paths=[path], decisions=["ADR-001"],
                checks=["PLAN", "GAPS"], steps=["固定输入", "对照验收"], acceptance="测试通过")


def job(*args):
    return dict(spec(*args), status="pending", attempts=0, checkpoints=[])


class Ledger(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.now = "2026-01-01T12:00:00Z"
        for path in ("docs/decisions", "docs/evidence", "src", "web", "tests/fixtures", "out/run"):
            (self.root / path).mkdir(parents=True)
        for path in ("AGENTS.md", "README.md", "开发方案.md", "Cargo.toml", "Cargo.lock",
                     "启动工作台.command", ".gitignore", "docs/多Agent协作.md", "docs/测试计划.md",
                     "docs/移植范围.md", "docs/decisions/ADR-001.md", "src/lib.rs", work.LOG):
            (self.root / path).touch()
        (self.root / "docs/项目目标.md").write_text("## G1 目标\n")
        (self.root / "tests/fixtures/opening-conditions.json").write_text('{"cases":[]}')
        data = dict(version=2, session_config={"concurrency_mode": "concurrent"},
                    session_count=0, created=self.now, last_session=self.now,
                    tasks=[job(), job("DEV-02", "web", ["DEV-01"]), job("DEV-03", "src/lib.rs"),
                           job("DEV-04", "tests")])
        (self.root / work.STATE).write_text(work.encode(data))
        (self.root / work.BOARD).write_text(work.render(work.validate(data, self.root)))
        self.patch = patch.object(work, "ROOT", self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def state(self):
        return work.read(self.root / work.STATE)

    def act(self, *command, owner="alice"):
        args = work.parser().parse_args([*command, "--agent", owner])
        with work.lock(self.root):
            return work.transition(self.root, args, self.now)

    def step(self, number, owner="alice", path="src/lib.rs"):
        self.act("step", "DEV-01", str(number), "--note", "小样例已核对", "--evidence", path,
                 owner=owner)

    def evidence(self):
        # Generated from fixture data only. Test artifacts live in self.root/out.
        report = dict(schema=verify.SCHEMA, suite="full", source_sha256=verify.fingerprint(self.root),
                      started_at=self.now, finished_at=self.now, status="passed",
                      plans={"DEV-01": verify.task_digest(self.state()["tasks"][0])}, checks=[])
        dest = self.root / "out/run/report.json"
        samples = {
            "TOOLS": "Ran 1 test",
            "WEB": "# pass 1",
            "RUST": "test result: ok. 1 passed",
            "STUDIO": '{"verified":["test"],"pairs":1}',
            "CAL": '{"cases":1,"including_post_match":{}}',
            "GAPS": ('{"tags_at_level_8":102,"require_more_inputs":{},"open":[],'
                     '"cases":[{"id":"a","task":"DEV-01","status":"verified"}]}'),
        }
        for key in verify.FULL:
            log = dest.parent / (key + ".log")
            log.write_text(samples.get(key, "{}"))
            report["checks"].append(dict(id=key, status="passed", exit=0,
                                         log_sha256=verify.digest(log.read_bytes()),
                                         summary=verify.summary(key, log.read_text())))
        dest.write_text(work.encode(report))
        return dest

    def finish(self, path):
        self.act("finish", "DEV-01", "--report", str(path), "--note", "基线复核")

    def test_unknown_cycle_duplicate_and_missing_decision_rejected(self):
        for key, field, value in [(0, "depends_on", ["DEV-02"]), (1, "depends_on", ["MISSING"]),
                                  (0, "id", "DEV-03"), (0, "decisions", ["ADR-999"]),
                                  (0, "paths", ["../outside"]), (0, "goal", "G99"),
                                  (0, "checks", ["NEVER-RUN"])]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                data = self.state()
                data["tasks"][key][field] = value
                work.validate(data, self.root)

    def test_parallel_claims_are_serialized_and_check_write_ranges(self):
        env = dict(os.environ, HARNESS_STATE_ROOT=str(self.root))
        args = [sys.executable, str(TOOLS / "work.py"), "claim", "DEV-01", "--agent"]
        procs = [subprocess.Popen([*args, name], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  cwd=self.root, env=env) for name in ("alice", "bob")]
        output = [p.communicate(timeout=15) for p in procs]
        self.assertEqual(sorted(p.returncode for p in procs), [0, 1], output)
        with self.assertRaisesRegex(ValueError, "占用路径"):
            self.act("claim", "DEV-03")
        with self.assertRaisesRegex(ValueError, "等待"):
            self.act("claim", "DEV-02")
        self.act("claim", "DEV-04", owner="charlie")
        self.assertEqual(self.state()["session_count"], 2)

    def test_operator_cannot_steal_skip_steps_or_use_outside_proof(self):
        self.act("claim", "DEV-01")
        with self.assertRaises(ValueError):
            self.act("claim", "DEV-01", owner="bob")
        with self.assertRaises(ValueError):
            self.step(1, owner="bob")
        with self.assertRaises(ValueError):
            self.step(2)
        for path in ("../file", "out/private", "missing", ".git/config", "/etc/hosts", "src/lib.rs#fake"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.step(1, path=path)
        self.step(1)
        with self.assertRaises(ValueError):
            self.step(1)
        with self.assertRaises(ValueError):
            self.finish(self.evidence())
        self.assertEqual(len(self.state()["tasks"][0]["checkpoints"]), 1)

    def test_expiry_and_blocked_handoff_keep_prior_owner_evidence(self):
        self.act("claim", "DEV-01")
        self.step(1)
        self.now = "2026-01-01T17:01:00Z"
        with self.assertRaisesRegex(ValueError, "过期"):
            self.step(2)
        with self.assertRaises(ValueError):
            self.act("claim", "DEV-01", owner="bob")
        self.act("claim", "DEV-01", "--note", "接手中断的任务", owner="bob")
        self.act("release", "DEV-01", "--blocked", "--note", "缺少输入", owner="bob")
        with self.assertRaisesRegex(ValueError, "解除阻塞"):
            self.act("claim", "DEV-01")
        self.act("claim", "DEV-01", "--note", "输入已到", owner="carol")
        self.act("renew", "DEV-01", owner="carol")
        self.step(2, owner="carol")
        t = self.state()["tasks"][0]
        self.assertEqual([p["by"] for p in t["checkpoints"]], ["alice", "carol"])
        self.assertIn("BLOCKED [DEV-01]", (self.root / work.LOG).read_text())

    def test_acceptance_rejects_stale_inputs_failed_or_partial_checks_and_open_gaps(self):
        self.act("claim", "DEV-01")
        self.step(1)
        self.step(2)
        path = self.evidence()
        (self.root / "src/lib.rs").write_text("changed")
        with self.assertRaisesRegex(ValueError, "源码不一致"):
            self.finish(path)
        for change in ("failed", "missing", "open", "log", "plan", "time", "summary", "gap_status"):
            with self.subTest(change=change):
                report = work.read(self.evidence())
                if change == "failed":
                    report["checks"][0]["exit"] = 1
                elif change == "missing":
                    report["checks"].pop()
                elif change == "open":
                    report["status"] = "with_gaps"
                    row = next(t for t in report["checks"] if t["id"] == "GAPS")
                    log = path.parent / "GAPS.log"
                    raw = work.read(log)
                    raw["cases"][0]["status"] = "open"
                    raw["open"] = ["a"]
                    log.write_text(work.encode(raw))
                    row.update(status="open", summary=verify.summary("GAPS", log.read_text()),
                               log_sha256=verify.digest(log.read_bytes()))
                elif change == "gap_status":
                    report["status"] = "with_gaps"
                elif change == "summary":
                    report["checks"][1]["summary"]["passed"] = 999999
                elif change == "log":
                    (path.parent / "PLAN.log").write_text("changed")
                elif change == "plan":
                    report["plans"]["DEV-01"] = "changed"
                else:
                    report["started_at"] = "2025-01-01T00:00:00Z"
                path.write_text(work.encode(report))
                with self.assertRaises(ValueError):
                    self.finish(path)
        self.assertEqual(self.state()["tasks"][0]["status"], "in_progress")
        self.assertFalse((self.root / "docs/evidence/DEV-01.json").exists())

    def test_accepted_evidence_survives_subsequent_work_and_releases_dependency(self):
        self.act("claim", "DEV-01")
        self.step(1)
        self.step(2)
        self.finish(self.evidence())
        self.assertEqual(work.read(self.root / (work.STATE + ".bak"))["tasks"][0]["status"], "in_progress")
        self.assertEqual(self.state()["tasks"][0]["completed_by"], "alice")
        (self.root / "src/lib.rs").write_text("later change")
        self.act("claim", "DEV-02")
        work.audit(self.root, self.state())
        with self.assertRaises(ValueError):
            self.act("claim", "DEV-01")
        (self.root / work.BOARD).write_text("obsolete")
        with self.assertRaisesRegex(ValueError, "过期"):
            work.audit(self.root, self.state())
        work.transition(self.root, work.parser().parse_args(["board"]), self.now)
        work.audit(self.root, self.state())
        (self.root / work.LOG).write_text("")
        with self.assertRaisesRegex(ValueError, "日志缺"):
            work.audit(self.root, self.state())

    def test_add_validates_spec_and_preserves_ledger_on_failure(self):
        path = self.root / "out/new.json"
        path.write_text(work.encode(spec("DEV-10", "src/feature.rs", ["DEV-03"])))
        self.act("add", str(path))
        before = self.state()
        self.assertEqual(before["tasks"][-1]["status"], "pending")
        with self.assertRaises(ValueError):
            self.act("add", str(path))
        self.assertEqual(self.state(), before)

    def test_notes_do_not_complete_a_step_and_audit_protects_archive(self):
        self.act("claim", "DEV-01")
        self.act("note", "DEV-01", "--note", "第 1 次复现失败，检查测试数据")
        self.assertFalse(self.state()["tasks"][0]["checkpoints"])
        self.assertIn("NOTE [DEV-01] agent=alice", (self.root / work.LOG).read_text())
        self.step(1)
        self.step(2)
        self.finish(self.evidence())
        proof = self.root / "docs/evidence/DEV-01.json"
        proof.write_text(proof.read_text().replace('"passed": 1', '"passed": 999'))
        with self.assertRaisesRegex(ValueError, "存档报告"):
            work.audit(self.root, self.state())

    def test_recording_coverage_counts_rounds_across_clips(self):
        data = dict(clips=11, rounds=27, measured=27, frames=8790)
        for key in ("MEDIA", "REPORTS"):
            self.assertEqual(verify.summary(key, json.dumps(data)), data)
            for missing in (dict(measured=11), dict(measured=0), dict(measured=26), dict(frames=0)):
                with self.subTest(key=key, missing=missing), self.assertRaises(ValueError):
                    verify.summary(key, json.dumps(dict(data, **missing)))
        self.assertEqual(verify.summary("INDEX", '{"measured":0}')["measured"], 0)

    def test_snapshot_hashes_reject_unrecorded_or_modified_source(self):
        files = ["chess.js", "job.js", "race.js", "equip.js"]
        for name in files:
            (self.root / name).write_text(name)
        notes = self.root / "docs/校准与实测.md"
        notes.write_text("\n".join(f"/{name}) | `{verify.digest(name.encode())}`" for name in files))
        self.assertEqual(len(verify.snapshot_hashes(self.root, self.root)), 4)
        (self.root / files[0]).write_text("changed")
        with self.assertRaisesRegex(ValueError, "版本"):
            verify.snapshot_hashes(self.root, self.root)

    def test_runner_reports_zero_tests_and_nonzero_exit_as_failure(self):
        d = self.root / "out/run"
        for snippet in ("print('Ran 0 tests')", "raise SystemExit(3)"):
            result = verify.execute("TOOLS", [sys.executable, "-c", snippet], d)
            self.assertEqual(result["status"], "failed")
        out = verify.execute("INDEX", [sys.executable, "-c", "print('invalid')"], d)
        self.assertEqual(out["status"], "failed")
        self.assertIn("error", out)

    def test_fingerprint_ignores_local_artifacts_and_tracks_uncommitted_sources(self):
        original = verify.fingerprint(self.root)
        (self.root / "out/secrets.json").write_text("{}")
        (self.root / "docs/evidence/file.json").write_text("{}")
        self.assertEqual(original, verify.fingerprint(self.root))
        (self.root / "web/feature.mjs").write_text("export const x = 3")
        self.assertNotEqual(original, verify.fingerprint(self.root))
        (self.root / "web/invalid.js").symlink_to(self.root / "out/secrets.json")
        with self.assertRaises(ValueError):
            verify.fingerprint(self.root)

    def test_portable_archive_includes_evidence_excludes_outputs_and_detects_changes(self):
        self.act("claim", "DEV-01")
        self.step(1)
        self.step(2)
        self.finish(self.evidence())
        for name in ("out/private.json", ".env", "src/.env.json", "docs/video.mp4",
                     "docs/evidence/unrelated.json"):
            (self.root / name).write_text("LOCAL_ONLY")
        archive = handoff.pack(self.root)
        saved = archive.read_bytes()
        self.assertEqual(saved, handoff.pack(self.root).read_bytes())
        with zipfile.ZipFile(archive) as data:
            self.assertIsNone(data.testzip())
            self.assertIn("alphajcc/docs/evidence/DEV-01.json", data.namelist())
            for name in data.namelist():
                self.assertNotIn(b"LOCAL_ONLY", data.read(name))
                self.assertFalse(name.endswith((".bak", ".tmp")))
            self.assertTrue(data.getinfo("alphajcc/启动工作台.command").external_attr >> 16 & 0o111)
            data.extractall(self.root / "out")
        child = self.root / "out/alphajcc"
        self.assertEqual(handoff.check(child)["source_sha256"], verify.fingerprint(self.root))
        (child / "src/lib.rs").write_text("new local source")
        with self.assertRaisesRegex(ValueError, "src/lib.rs"):
            handoff.check(child)

    def test_isolated_worker_checks_local_proof_before_central_acceptance(self):
        with zipfile.ZipFile(handoff.pack(self.root)) as archive:
            archive.extractall(self.root / "out")
        child = self.root / "out/alphajcc"
        with patch.object(work, "ROOT", child):
            self.act("claim", "DEV-01")
            (child / "src/new.rs").write_text("feature")
            self.step(1, path="src/new.rs")
            self.step(2)
            work.audit(self.root, self.state())
            with self.assertRaisesRegex(ValueError, "集成目录"):
                self.finish(self.evidence())
        with self.assertRaisesRegex(ValueError, "尚未集成"):
            self.finish(self.evidence())
        (self.root / "src/new.rs").write_text("feature")
        self.finish(self.evidence())
        work.audit(self.root, self.state())
