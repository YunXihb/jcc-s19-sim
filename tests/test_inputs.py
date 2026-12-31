"""Keep the distinction between known gaps, rejected inputs and actual regressions."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import check_inputs as probes


class OpeningConditions(unittest.TestCase):
    def setUp(self):
        self.fixture = json.loads(probes.FIXTURE.read_bytes())
        self.cases = {row["id"]: row for row in self.fixture["cases"]}

    def test_audited_pairs_and_holders_are_still_in_scope(self):
        self.assertEqual(len(self.cases), len(self.fixture["cases"]))
        self.assertEqual((self.fixture["first_seed"], self.fixture["runs"]), (0, 256))
        expected = {"gambler_gold": "IN-03", "fourcing": "IN-02", "collab": "IN-04",
                    "investment_strategy": "IN-02"}
        for name, task in expected.items():
            case = self.cases[name]
            self.assertEqual(case["task"], task)
            self.assertNotEqual(*case["baseline"])
            before = deepcopy(case)
            a, b = (probes.variant(case, k) for k in ("control", "treatment"))
            self.assertNotEqual(a, b)
            self.assertEqual(case, before)
            if name == "fourcing":
                self.assertEqual(a["board"][0], b["board"][0])
                self.assertIs(a["board"][1]["four_cost_bonus"], False)
                self.assertIs(b["board"][1]["four_cost_bonus"], True)
            if name == "collab":
                self.assertNotIn("collab", a)
                self.assertEqual(b["collab"], 0)

    def test_known_field_gap_checks_default_behavior_and_unknown_errors_fail(self):
        case = self.cases["gambler_gold"]
        baseline = dict(wins=1, draws=0, duration_ms_sum=20, first_hp_sum=9)
        case["baseline"][0] = baseline

        def call(method, body):
            if method == "check":
                if "gold" in body.get("board_options", {}):
                    return {"error": "unknown field `gold`, expected another option"}
                return {}
            return dict(outcome="board", duration_ms=20, scores=[{"hp": 9}])

        self.assertEqual(probes.probe_case(call, case, 0, 1)["status"], "open")
        with self.assertRaisesRegex(ValueError, "默认组漂移"):
            probes.probe_case(call, case, 0, 2)
        for error in ["unknown hero", "unknown field `board_options`, expected `gold`"]:
            with self.assertRaisesRegex(ValueError, "新的错误"):
                probes.probe_case(lambda *_: {"error": error}, case, 0, 1)

    def test_accepted_but_ignored_condition_fails_even_when_default_matches(self):
        case = self.cases["collab"]
        case["baseline"] = [dict(wins=1, draws=0, duration_ms_sum=1, first_hp_sum=hp)
                            for hp in (3, 6)]

        def call(method, body):
            if method == "check":
                return {}
            self.assertEqual(body["seed"], 12)
            return dict(outcome="board", duration_ms=1, scores=[{"hp": 6 if "collab" in body else 3}])

        self.assertEqual(probes.probe_case(call, case, 12, 1)["status"], "verified")

        def ignores_condition(method, body):
            return call(method, {k: v for k, v in body.items() if k != "collab"})

        with self.assertRaisesRegex(ValueError, "对照偏离"):
            probes.probe_case(ignores_condition, case, 12, 1)

    def test_silent_missing_history_is_a_regression(self):
        labels = sorted(probes.NEEDS_HISTORY) + ["test" + str(i) for i in range(100)]

        def call(method, body=None):
            return {"augments": labels} if method == "bootstrap" else {}

        with self.assertRaisesRegex(ValueError, "缺少历史"):
            probes.probe(call)
