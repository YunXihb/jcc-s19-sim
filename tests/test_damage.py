"""QA-01 independent damage ledger verification and tamper localization tests."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import audit_damage as ad


def _resolve_binary() -> Path | None:
    for candidate in (
        ROOT / "target" / "release" / "jcc-s19-sim",
        ROOT / "target" / "debug" / "jcc-s19-sim",
    ):
        if candidate.is_file():
            return candidate
    return None


class IndependentDamageAudit(unittest.TestCase):
    def setUp(self):
        self.fixture = json.loads(ad.DEFAULT_FIXTURE.read_text(encoding="utf-8"))
        self.snapshot = deepcopy(self.fixture["replay_snapshot"])

    def test_clean_fixture_snapshot_balances_and_covers_all_mechanisms(self):
        result = ad.audit_report(self.snapshot)
        self.assertTrue(result["ok"], result["divergences"])
        self.assertEqual(result["divergence_count"], 0)
        self.assertIsNone(result["first_divergence"])
        self.assertEqual(result["hits_total"], 11)
        self.assertEqual(result["verified_hits"], 11)
        self.assertGreater(result["verifiable_checks"], 100)

        cov = result["feature_coverage"]
        for key in (
            "school_physical",
            "school_magic",
            "school_true",
            "reduction_nonzero",
            "penetration_nonzero",
            "durability_nonzero",
            "trait_fraction_nonzero",
            "alternative_delta_nonzero",
            "flat_block_nonzero",
            "absorbed_nonzero",
            "overkill_nonzero",
            "deferred_nonzero",
            "transferred_nonzero",
            "redirected_nonzero",
            "direct_or_bleed_true_effect",
        ):
            self.assertGreater(cov.get(key, 0), 0, f"missing mechanism coverage: {key}")

    def test_reports_unverifiable_intermediate_reasons_explicitly(self):
        result = ad.audit_report(self.snapshot)
        by_code = {row["code"]: row for row in result["unverifiable"]}
        self.assertIn("amp_and_skill_raw", by_code)
        self.assertIn("pre_hit_defense_state", by_code)
        self.assertIn("durability_and_flat_block_origin", by_code)
        self.assertIn("mid_tick_shield_hp_and_deferred_schedule", by_code)
        self.assertEqual(by_code["amp_and_skill_raw"]["amp_changed_hits"], 1)
        self.assertEqual(by_code["mid_tick_shield_hp_and_deferred_schedule"]["transferred_followup_matched"], 1)
        self.assertEqual(by_code["mid_tick_shield_hp_and_deferred_schedule"]["transferred_followup_unmatched"], 0)
        for row in by_code.values():
            self.assertTrue(row["missing_fields"])
            self.assertTrue(row["reason"])

        # A minimal single-hit-per-tick pure true-damage replay has zero missing intermediates.
        pure_true = {
            "seed": 9,
            "outcome": "board",
            "duration_ms": 250,
            "opening": {"schema": "jcc-s19-sim/1", "tick_ms": 250, "request": {"profile": "jcc-19.4", "seed": 9}},
            "scores": [
                {"actor": 0, "side": "board", "name": "A", "hp": 100, "damage": 40, "hp_damage": 40,
                 "shield_damage": 0, "taken_hp": 0, "absorbed": 0, "overkill": 0},
                {"actor": 1, "side": "opponent", "name": "B", "hp": 60, "damage": 0, "hp_damage": 0,
                 "shield_damage": 0, "taken_hp": 40, "absorbed": 0, "overkill": 0},
            ],
            "replay": {
                "frames": [
                    {"tick": 0, "actors": [
                        {"hp": 100, "max_hp": 100, "shield": 0, "hp_damage": 0, "absorbed": 0},
                        {"hp": 100, "max_hp": 100, "shield": 0, "hp_damage": 0, "absorbed": 0},
                    ]},
                    {"tick": 1, "actors": [
                        {"hp": 100, "max_hp": 100, "shield": 0, "hp_damage": 40, "absorbed": 0},
                        {"hp": 60, "max_hp": 100, "shield": 0, "hp_damage": 0, "absorbed": 0},
                    ]},
                ],
                "hits": [
                    {
                        "launched": 1, "tick": 1, "source": 0, "target": 1, "trigger": "effect",
                        "school": "true", "packet": 40, "before_defense": 40,
                        "resistance": 0, "reduction_pct": 0, "penetration_pct": 0,
                        "effective_resistance": 0.0, "durability_pct": 0,
                        "durability_sources": {k: 0 for k in ad.DURABILITY_KEYS},
                        "flat_block": 0, "displayed": 40, "after_defense": 40,
                        "alternative_damage": 40, "alternative_delta": 0,
                        "absorbed": 0, "hp_lost": 40, "overkill": 0,
                    }
                ],
            },
        }
        pure_res = ad.audit_report(pure_true)
        self.assertTrue(pure_res["ok"])
        self.assertEqual(pure_res["unverifiable_count"], 0)

    def test_single_hit_tamper_mutations_pinpoint_seed_tick_source_and_target(self):
        cases = [
            # (name, hit_idx, mutator, expected_check, expected_field)
            ("resistance_effective", 0, lambda h: h.__setitem__("effective_resistance", 46.5),
             "effective_resistance", "effective_resistance"),
            ("durability_sum", 1, lambda h: h.__setitem__("durability_pct", 36),
             "durability_sum", "durability_pct"),
            ("alternative_damage", 1, lambda h: h.__setitem__("alternative_damage", 95),
             "alternative_damage", "alternative_damage"),
            ("alternative_delta", 1, lambda h: h.__setitem__("alternative_delta", 5),
             "alternative_delta", "alternative_delta"),
            ("flat_block_displayed", 2, lambda h: h.__setitem__("flat_block", 15),
             "mitigated_displayed", "displayed"),
            ("displayed_tamper", 2, lambda h: h.__setitem__("displayed", 49),
             "mitigated_displayed", "displayed"),
            ("after_defense_tamper", 2, lambda h: h.__setitem__("after_defense", 47),
             "mitigated_after_defense", "after_defense"),
            ("true_bypass_resistance", 4, lambda h: h.__setitem__("resistance", 10),
             "true_bypass", "resistance"),
            ("absorbed_conservation", 0, lambda h: h.__setitem__("absorbed", 29),
             "packet_conservation", "after_defense"),
            ("hp_lost_conservation", 0, lambda h: h.__setitem__("hp_lost", 51),
             "packet_conservation", "after_defense"),
            ("deferred_conservation", 5, lambda h: h.__setitem__("deferred", 19),
             "packet_conservation", "after_defense"),
            ("transferred_conservation", 6, lambda h: h.__setitem__("transferred", 48),
             "packet_conservation", "after_defense"),
            ("redirected_from_self", 8, lambda h: h.__setitem__("redirected_from", 0),
             "redirect", "redirected_from"),
            ("redirected_from_bool", 8, lambda h: h.__setitem__("redirected_from", True),
             "redirect", "redirected_from"),
            ("cancelling_durability_sign", 4, lambda h: h["durability_sources"].update({"trait_bonus": 10, "role": -10}),
             "non_negative", "durability_sources.role"),
            ("overkill_conservation", 9, lambda h: h.__setitem__("overkill", 14),
             "packet_conservation", "after_defense"),
        ]
        for label, hit_idx, mutate, expected_check, expected_field in cases:
            with self.subTest(label=label):
                tampered = deepcopy(self.snapshot)
                target_hit = tampered["replay"]["hits"][hit_idx]
                mutate(target_hit)
                res = ad.audit_report(tampered)
                self.assertFalse(res["ok"], f"{label} should fail audit")
                div = res["first_divergence"]
                self.assertIsNotNone(div)
                self.assertEqual(div["seed"], 42)
                self.assertEqual(div["tick"], target_hit["tick"])
                self.assertEqual(div["hit_index"], hit_idx)
                self.assertEqual(div["source"], target_hit["source"])
                self.assertEqual(div["target"], target_hit["target"])
                self.assertEqual(div["check"], expected_check)
                self.assertEqual(div["field"], expected_field)

    def test_score_and_frame_tamper_localization(self):
        # Tamper actor score hp_damage.
        bad_score = deepcopy(self.snapshot)
        bad_score["scores"][0]["hp_damage"] += 1
        res = ad.audit_report(bad_score)
        self.assertFalse(res["ok"])
        div = res["first_divergence"]
        self.assertEqual((div["seed"], div["tick"], div["source"], div["check"], div["field"]),
                         (42, 5, 0, "actor_scores", "hp_damage"))

        # Tamper intermediate frame cumulative absorbed.
        bad_frame = deepcopy(self.snapshot)
        bad_frame["replay"]["frames"][2]["actors"][2]["absorbed"] -= 1
        res = ad.audit_report(bad_frame)
        self.assertFalse(res["ok"])
        div = res["first_divergence"]
        self.assertEqual((div["seed"], div["tick"], div["target"], div["check"], div["field"]),
                         (42, 2, 2, "frame_cumulative", "absorbed"))

        # Tamper final frame HP.
        bad_hp = deepcopy(self.snapshot)
        bad_hp["replay"]["frames"][-1]["actors"][0]["hp"] -= 5
        res = ad.audit_report(bad_hp)
        self.assertFalse(res["ok"])
        div = res["first_divergence"]
        self.assertEqual((div["seed"], div["tick"], div["target"], div["check"], div["field"]),
                         (42, 5, 0, "final_hp", "hp"))

        # Out-of-bounds or duplicate score actor index must report divergence without crashing.
        bad_actor = deepcopy(self.snapshot)
        bad_actor["scores"][0]["actor"] = 99
        res = ad.audit_report(bad_actor)
        self.assertFalse(res["ok"])
        self.assertEqual(res["first_divergence"]["check"], "scores")

        dup_actor = deepcopy(self.snapshot)
        dup_actor["scores"][1]["actor"] = 0
        res = ad.audit_report(dup_actor)
        self.assertFalse(res["ok"])
        self.assertTrue(any(d["check"] == "scores" and d["field"] == "actor" for d in res["divergences"]))

    def test_live_dual_ruleset_full_board_suite_and_tamper(self):
        binary = _resolve_binary()
        if binary is None:
            self.skipTest("未构建 jcc-s19-sim 二进制，跳过实跑回放复核")
        suite = ad.audit_suite(binary=binary)
        self.assertTrue(suite["ok"], suite["first_divergence"])
        # 1 snapshot + (duel*1 + 8v8*2 + observed_timed*1 + full_mechanisms*1) * 2 rulesets = 11 cases
        self.assertEqual(suite["cases"], 11)
        self.assertGreater(suite["total_hits"], 3000)

        # Verify both rulesets exercised full mechanisms in full_mechanisms scenario.
        by_case = {row["case"]: row for row in suite["results"]}
        for prof in ("jcc-19.4", "tft-19.1c"):
            row = by_case[f"full_mechanisms:{prof}:seed=0"]
            self.assertTrue(row["ok"], row["first_divergence"])
            cov = row["feature_coverage"]
            for key in (
                "school_physical", "school_magic", "school_true",
                "reduction_nonzero", "penetration_nonzero",
                "durability_nonzero", "trait_fraction_nonzero",
                "alternative_delta_nonzero", "flat_block_nonzero",
                "absorbed_nonzero", "overkill_nonzero",
                "deferred_nonzero", "transferred_nonzero",
            ):
                self.assertGreater(cov.get(key, 0), 0, f"{prof} missing {key}")

        # Inject a single-hit tamper into a real jcc-19.4 8v8 replay and verify localization.
        live_rep = ad.run_replay(ROOT / "examples" / "8v8.json", profile="jcc-19.4", seed=7, binary=binary)
        clean = ad.audit_report(live_rep)
        self.assertTrue(clean["ok"])
        tampered = deepcopy(live_rep)
        pick = next(i for i, h in enumerate(tampered["replay"]["hits"]) if h["flat_block"] > 0)
        hit = tampered["replay"]["hits"][pick]
        hit["displayed"] += 1
        bad = ad.audit_report(tampered)
        self.assertFalse(bad["ok"])
        div = bad["first_divergence"]
        self.assertEqual(div["seed"], 7)
        self.assertEqual(div["profile"], "jcc-19.4")
        self.assertEqual(div["tick"], hit["tick"])
        self.assertEqual(div["hit_index"], pick)
        self.assertEqual(div["source"], hit["source"])
        self.assertEqual(div["target"], hit["target"])
        self.assertEqual(div["check"], "mitigated_displayed")


if __name__ == "__main__":
    unittest.main()
