"""RULE-01 applicability audit tests: 33 four-star sheets, Hyperpop emblem, and 69 upstream augment exclusions."""
from __future__ import annotations

from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import check_rules as cr


def _resolve_binary() -> Path | None:
    for candidate in (
        ROOT / "target" / "release" / "jcc-s19-sim",
        ROOT / "target" / "debug" / "jcc-s19-sim",
    ):
        if candidate.is_file():
            return candidate
    return None


class JccRuleScopeAudit(unittest.TestCase):
    def test_offline_four_star_emblem_and_exclusion_boundaries(self):
        source_dir = ROOT / "out" / "audit" / "source"
        upstream_catalog = ROOT / "out" / "audit" / "upstream" / "src" / "season" / "catalog.data"
        report = cr.run_audit(
            source_dir=source_dir if source_dir.is_dir() else None,
            upstream_catalog=upstream_catalog if upstream_catalog.is_file() else None,
            binary=_resolve_binary(),
        )
        self.assertTrue(report["ok"])

        # 1. Four-star boundaries.
        fs = report["four_star"]
        self.assertEqual(fs["core_four_star_sheet_count"], 33)
        self.assertEqual(fs["one_cost_missing_hp4"], [])
        self.assertEqual(fs["high_cost_nonzero_hp4"], [])
        self.assertTrue(fs["public_input_restricted_to_1_to_3"])
        self.assertEqual(fs["classification"], "insufficient_evidence")
        self.assertEqual(fs["kda_tour_eligible_keys"], [6, 7, 19])
        self.assertEqual(fs["kda_tour_eligible_names"], ["莉莉娅", "妮蔻", "古拉加斯"])
        self.assertEqual(fs["hero_augment_panel_keys"], [0, 4, 6, 8, 9, 15, 29])

        if fs["snapshot"]["checked"]:
            self.assertEqual(fs["snapshot"]["total_visible_four_star_rows_in_chess_js"], 94)
            self.assertEqual(fs["snapshot"]["high_cost_static_four_star_rows"], 61)
            self.assertEqual(fs["snapshot"]["compared_fields_for_33_sheets"], 99)
            self.assertEqual(fs["snapshot"]["hp_and_ad_fields_matched"], 66)
            self.assertEqual(fs["snapshot"]["diffs"], [])

        # 2. Emblem boundaries (HyperpopEmblem absent from JCC 19.4).
        em = report["emblems"]
        self.assertEqual(em["core_emblem_count"], 22)
        self.assertEqual(em["catalog_emblem_count"], 21)
        self.assertEqual([e["gear"] for e in em["unmapped_core_emblems"]], ["hyperpop_emblem"])
        self.assertEqual(len(em["hyperpop_native_heroes"]), 5)
        self.assertTrue(em["hyperpop_max_threshold_reachable_without_emblem"])
        self.assertEqual(em["classification"], "insufficient_evidence")

        if em["snapshot"]["checked"]:
            self.assertEqual(em["snapshot"]["hyperpop_emblem_matches_in_equip_js"], [])
            self.assertEqual(em["snapshot"]["non_catalog_emblem_rows"], [{"id": 3005, "name": "纹章之书"}])

        # 3. Exact 69 upstream combat-to-combat exclusions + single-stage constraints.
        ex = report["augment_exclusions"]
        self.assertEqual(ex["combat_augment_count"], 102)
        self.assertEqual(ex["upstream_exclusion_pair_count"], 69)
        self.assertEqual(
            ex["counts_by_category"],
            {
                "emblem_economy": 1,
                "item_cluster": 14,
                "itemless_conflict": 6,
                "management_track_cross": 4,
                "positioning_cluster": 32,
                "tiered_upgrade": 12,
            },
        )
        self.assertEqual(ex["single_stage_only_counts"], {"2": 27, "3": 7, "4": 3})
        self.assertEqual(ex["classification"], "experimental_allowed")

        if ex["upstream_catalog_check"]["checked"]:
            self.assertEqual(ex["upstream_catalog_check"]["upstream_total_cards"], 350)
            self.assertEqual(ex["upstream_catalog_check"]["upstream_combat_cards"], 102)
            self.assertEqual(ex["upstream_catalog_check"]["missing_from_embedded"], [])
            self.assertEqual(ex["upstream_catalog_check"]["extra_in_embedded"], [])
            self.assertEqual(ex["upstream_catalog_check"]["stage_only_diffs"], {})

        # 4. Live CLI enforcement checks (when binary is built).
        cli = report["cli_probe"]
        if cli["checked"]:
            self.assertTrue(cli["star_4_rejected"])
            self.assertTrue(cli["hyperpop_emblem_rejected"])
            self.assertTrue(cli["duplicate_identical_augment_rejected"])
            self.assertTrue(cli["over_three_augments_rejected"])
            self.assertTrue(cli["upstream_exclusion_pair_experimental_allowed"])
            self.assertTrue(cli["investment_pair_rejected_without_interest"])
            self.assertTrue(cli["investment_pair_allowed_with_interest"])

    def test_pure_repo_offline_mode_requires_no_out_dir(self):
        report = cr.run_audit(source_dir=None, upstream_catalog=None, binary=None)
        self.assertTrue(report["ok"])
        self.assertFalse(report["four_star"]["snapshot"]["checked"])
        self.assertFalse(report["emblems"]["snapshot"]["checked"])
        self.assertFalse(report["augment_exclusions"]["upstream_catalog_check"]["checked"])
        self.assertFalse(report["cli_probe"]["checked"])
        self.assertEqual(report["four_star"]["core_four_star_sheet_count"], 33)
        self.assertEqual(report["augment_exclusions"]["upstream_exclusion_pair_count"], 69)


if __name__ == "__main__":
    unittest.main()
