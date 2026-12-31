from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import historical_h_overlay as h


def fixtures():
    old, cur = {f: {} for f in ("chess.js","equip.js","job.js","race.js")}, None
    for key,name in h.ROWS.items():
        row = {field:"same" for field in h.PANEL}
        row["name"] = name
        row["skillBriefValue"] = "1/2/3"
        old["chess.js"][key] = row
    old["chess.js"]["11563"]["skillBriefValue"] = "37/56/84"
    old["chess.js"]["12567"]["skillBriefValue"] = "550/825/1160|20/30/45|45/68/100"
    for key in ("1002","1006"):
        old["equip.js"][key] = {"name":key,"basicDesc":"same"}
    for filename,keys in h.TRAITS.items():
        for key in keys:
            old[filename][key] = {"name":key,"desc2":"same"}
    cur = deepcopy(old)
    cur["chess.js"]["11563"]["skillBriefValue"] = "33/50/75"
    cur["chess.js"]["12567"]["skillBriefValue"] = "470/675/1035|18/27/40|45/68/100"
    cur["job.js"]["353"]["desc2"] = "changed at inactive tier"
    profile = {"mechanics":{"ziggs_passive":[33,50,75],"seraphine_main":[470,675,1035],
                            "seraphine_note":[18,27,40], "unrelated":[1,2,3]},
               "other_fields":{"unchanged":True}}
    return profile,old,cur


class HistoricalOverlay(unittest.TestCase):
    def test_case_is_pinned_by_bytes(self):
        data = (ROOT/"examples/observed-timed.json").read_bytes()
        h.check_case(data)
        with self.assertRaises(ValueError):
            h.check_case(data + b"\n")

    def test_only_three_first_star_fields_change(self):
        profile, old, cur = fixtures()
        saved = deepcopy(profile)
        overlay, evidence = h.build_overlay(profile, old, cur)
        self.assertEqual(profile, saved)
        expected = deepcopy(saved)
        expected["mechanics"]["ziggs_passive"][0] = 37
        expected["mechanics"]["seraphine_main"][0] = 550
        expected["mechanics"]["seraphine_note"][0] = 20
        self.assertEqual(overlay, expected)
        self.assertEqual(len(evidence["changes"]), 3)
        self.assertEqual([r["id"] for r in evidence["traits"] if r["active_in_H"]], ["523"])

    def test_drift_refuses_to_make_misleading_overlay(self):
        for action in ("panel", "item", "trait", "coefficient", "engine"):
            with self.subTest(action=action):
                p,a,b = fixtures()
                if action == "panel":
                    b["chess.js"]["21554"]["armor"] = "changed"
                if action == "item":
                    b["equip.js"]["1002"]["basicDesc"] = "changed"
                if action == "trait":
                    b["race.js"]["523"]["desc2"] = "changed"
                if action == "coefficient":
                    a["chess.js"]["12567"]["skillBriefValue"] = "100/200/300|20/30/45"
                if action == "engine":
                    p["mechanics"]["seraphine_main"][0] = 999
                with self.assertRaises(ValueError):
                    h.build_overlay(p,a,b)

    def test_frozen_snapshot_hash_and_header(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            raw = json.dumps({"version":"19.19.1","season":"S20","setId":"19","data":{}}).encode()
            (root/"chess.js").write_bytes(raw)
            expected = hashlib.sha256(raw).hexdigest()
            with patch.object(h,"HASHES",{"19.19.1":{"chess.js":expected}}):
                self.assertEqual(h.load_tables(root,"19.19.1"),{"chess.js":{}})
                (root/"chess.js").write_bytes(raw+b" ")
                with self.assertRaisesRegex(ValueError,"SHA-256"):
                    h.load_tables(root,"19.19.1")


if __name__ == "__main__":
    unittest.main()
