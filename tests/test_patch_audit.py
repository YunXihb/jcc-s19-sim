"""Synthetic fixtures: no external network, no licensed game resources."""
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import patch_audit as patch


def row(version=patch.PIN, **kw):
    return dict(version=version, season="S20", mode="19", name="棱彩音乐盛典", lang="CN",
                is_newest_version=1, version_start_time="2026-12-24",
                **{field: f"/19/{version}-S20/{name}" for name, field in patch.FIELDS.items()}) | kw


def raw(value):
    return json.dumps(value, ensure_ascii=False).encode()


def tables(version=patch.PIN, data=None):
    return {name: raw(dict(version=version, season="S20", setId="19",
                           data=data or {"1": {"name": "test", "value": 12}}))
            for name in patch.FIELDS}


class PatchAudit(unittest.TestCase):
    def test_select_exact_mode_language_and_unique_latest(self):
        old = row(is_newest_version=0)
        desired = row("19.19.5")
        self.assertEqual(patch.select_latest([old, row(lang="EN"), row(mode="7"), desired]), desired)
        for bad in ([old], [desired, desired], [row(herourl="/other/chess.js")]):
            with self.assertRaises(ValueError):
                patch.select_latest(bad)

    def test_unchanged_is_not_a_new_patch(self):
        before = tables()
        result = patch.audit(raw([row()]), before, before)
        self.assertEqual(result["status"], "unchanged")
        self.assertFalse(result["data_changed"])

    def test_same_version_republished_and_presentation_only(self):
        before = tables()
        after = tables(data={"1": {"name": "test", "value": 12, "picture": "new"}})
        result = patch.audit(raw([row()]), before, after)
        self.assertEqual(result["status"], "same_version_changed")
        self.assertFalse(result["data_changed"])

    def test_new_version_reports_field_changes_additions_and_removals(self):
        version = "19.19.5"
        before = tables(data={"1": {"value": 12, "optional": None}, "2": {"value": 3}})
        after = tables(version, {"1": {"value": 13}, "3": {"value": 8}})
        result = patch.audit(raw([row(version)]), before, after)
        self.assertEqual(result["status"], "new_version")
        self.assertTrue(result["data_changed"])
        t = result["tables"]["chess.js"]
        self.assertEqual((t["added"], t["removed"]), (["3"], ["2"]))
        self.assertEqual(t["changed"][0]["fields"]["value"]["after"], 13)
        self.assertFalse(t["changed"][0]["fields"]["optional"]["after_present"])

    def test_reject_mixed_snapshot_headers_and_empty_rows(self):
        before = tables()
        after = tables("19.19.5")
        after["equip.js"] = before["equip.js"]
        with self.assertRaisesRegex(ValueError, "equip.js: snapshot header mismatch"):
            patch.audit(raw([row("19.19.5")]), before, after)
        with self.assertRaises(ValueError):
            patch.parse_table(raw({"version": patch.PIN, "season": "S20", "setId": "19", "data": {}}),
                              patch.PIN, "chess.js")
