import copy
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from audit_damage import audit, audit_report, check_packet

FIXTURE = json.loads((ROOT / "tests/fixtures/damage_reference.json").read_text())


class DamageAudit(unittest.TestCase):
    def test_two_profiles_and_optional_zero_fields(self):
        for profile in ("jcc-19.4", "tft-19.1c"):
            report = copy.deepcopy(FIXTURE)
            report["opening"]["request"]["profile"] = profile
            result = audit(report)
            self.assertEqual(result["status"], "passed", result)
            self.assertEqual(result["checked_packets"], 2)
            self.assertEqual(result["checked_actor_frames"], 4)
            self.assertEqual(result["coverage"]["deferred"], 1)
            self.assertEqual(result["coverage"]["transferred"], 1)

    def test_corruption_locates_first_packet(self):
        fields = ("resistance", "reduction_pct", "penetration_pct", "flat_block",
                  "durability_pct", "alternative_damage", "alternative_delta",
                  "displayed", "after_defense", "absorbed", "hp_lost", "overkill",
                  "deferred", "transferred")
        for field in fields:
            with self.subTest(field=field):
                report = copy.deepcopy(FIXTURE)
                changes = 20 if field in ("reduction_pct", "penetration_pct") else 1
                report["replay"]["hits"][0][field] += changes
                result = audit(report)
                self.assertEqual(result["status"], "failed", result)
                self.assertEqual(result["seed"], 17)
                self.assertEqual({k: result["first_difference"][k] for k in
                                  ("packet", "tick", "source", "target")},
                                 dict(packet=0, tick=1, source=0, target=1))

    def test_frame_and_score_corruption(self):
        report = copy.deepcopy(FIXTURE)
        report["replay"]["frames"][1]["actors"][1]["absorbed"] += 1
        result = audit(report)
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["first_difference"]["tick"], 1)
        self.assertEqual(result["first_difference"]["actor"], 1)
        report = copy.deepcopy(FIXTURE)
        report["scores"][0]["damage"] += 1
        self.assertEqual(audit(report)["status"], "failed")

    def test_missing_evidence_not_passed(self):
        for key in ("resistance", "durability_sources", "displayed"):
            report = copy.deepcopy(FIXTURE)
            del report["replay"]["hits"][0][key]
            result = audit(report)
            self.assertEqual(result["status"], "incomplete")
            self.assertIn(key, result["first_difference"]["reason"])
        report = copy.deepcopy(FIXTURE)
        del report["replay"]
        self.assertEqual(audit(report)["status"], "incomplete")
        report = copy.deepcopy(FIXTURE)
        report["replay"]["hits"][0] = []
        self.assertEqual(audit(report)["status"], "failed")

    def test_fractional_mitigation_with_reduction_and_penetration(self):
        hit = copy.deepcopy(FIXTURE["replay"]["hits"][0])
        hit.update(resistance=100, reduction_pct=30, penetration_pct=40,
                   effective_resistance=42, before_defense_fraction_1e6=500000,
                   trait_bonus_fraction_1e4=5000,
                   alternative_damage=45, alternative_delta=1,
                   after_defense=44, displayed=44, hp_lost=26)
        # 100.5*100/142*(1-.305)-5 = 44.18..., multiplying .795*.9 gives 45.64...
        self.assertEqual(check_packet(hit), [26, 8, 4, 3, 3])

    def test_both_entry_points_reject_invalid_packet_fields(self):
        for key, value in (("packet", -10), ("packet_fraction_1e4", 10000),
                           ("trigger", "unknown"), ("displayed", 30.5), ("critical", 1),
                           ("redirected_from", 1), ("redirected_from", 2),
                           ("redirected_from", False), ("redirected_from", -1),
                           ("durability_sources", {**FIXTURE["replay"]["hits"][0]["durability_sources"],
                                                   "unknown": 7})):
            with self.subTest(key=key, value=value):
                report = copy.deepcopy(FIXTURE)
                report["replay"]["hits"][0][key] = value
                self.assertEqual(audit(report)["status"], "failed")
                result = audit_report(report)
                self.assertFalse(result["ok"])
                self.assertEqual(result["first_divergence"]["hit_index"], 0)
                self.assertLess(result["verified_hits"], 2)

    def test_incomplete_or_malformed_evidence_never_passes(self):
        for mutate, status in (
            (lambda r: r["replay"].pop("frames"), "incomplete"),
            (lambda r: r["replay"]["hits"][0].pop("resistance"), "incomplete"),
            (lambda r: r["replay"]["hits"].clear(), "failed"),
            (lambda r: r["scores"].clear(), "incomplete"),
            (lambda r: r.update(seed=18), "failed"),
            (lambda r: r["replay"]["hits"].__setitem__(0, []), "failed"),
            (lambda r: r["replay"]["frames"][0]["actors"][0].update(hp=101), "failed"),
            (lambda r: r["scores"].reverse(), "failed"),
            (lambda r: r["scores"][0].update(hp_damage=12.3), "failed"),
        ):
            report = copy.deepcopy(FIXTURE)
            mutate(report)
            result = audit_report(report)
            self.assertFalse(result["ok"])
            self.assertEqual(result["status"], status, result)
            self.assertIsNotNone(result["first_divergence"])

    def test_contact_order_and_capped_diagnostics(self):
        report = copy.deepcopy(FIXTURE)
        report["replay"]["hits"][1]["tick"] = 0
        result = audit_report(report)
        self.assertFalse(result["ok"])
        self.assertEqual(result["first_divergence"]["hit_index"], 1)
        for limit in (0, 1, 50):
            report = copy.deepcopy(FIXTURE)
            for hit in report["replay"]["hits"]:
                hit["displayed"] += 1000
            result = audit_report(report, max_divergences=limit)
            self.assertFalse(result["ok"])
            self.assertEqual(result["verified_hits"], 0)
            self.assertEqual(result["divergence_count"], 2)
            self.assertEqual(result["first_divergence"]["hit_index"], 0)
            self.assertEqual(len(result["divergences"]), min(2, limit))

    def test_cli_mixed_evidence_preserves_results_and_exit_status(self):
        script = ROOT / "tools/audit_damage.py"
        sample = ROOT / "tests/fixtures/damage_reference.json"
        proc = subprocess.run([sys.executable, script, sample, "-"], input="{}",
                              text=True, capture_output=True)
        self.assertEqual(proc.returncode, 2)
        self.assertEqual([json.loads(line)["status"] for line in proc.stdout.splitlines()],
                         ["passed", "incomplete"])
        report = copy.deepcopy(FIXTURE)
        del report["replay"]["hits"][0]["resistance"]
        proc = subprocess.run([sys.executable, script, "--replay", "-"], input=json.dumps(report),
                              text=True, capture_output=True)
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(json.loads(proc.stdout)["first_divergence"]["field"], "resistance")
        self.assertFalse(proc.stderr)

    def test_cli_nonzero_for_invalid_or_incomplete(self):
        script = str(ROOT / "tools/audit_damage.py")
        for status, code in (("passed", 0), ("failed", 1), ("incomplete", 2)):
            report = copy.deepcopy(FIXTURE)
            if status == "failed":
                report["replay"]["hits"][0]["displayed"] += 1
            if status == "incomplete":
                del report["replay"]
            proc = subprocess.run([sys.executable, script, "-"], input=json.dumps(report),
                                  text=True, capture_output=True)
            self.assertEqual(proc.returncode, code, proc.stdout + proc.stderr)
            self.assertEqual(json.loads(proc.stdout)["status"], status)


if __name__ == "__main__":
    unittest.main()
