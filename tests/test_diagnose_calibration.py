import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from diagnose_calibration import classify, diagnose, persistent, scenarios, window


def point(actor, at, status):
    return dict(actor=actor, at_ms=at, status=status)


class DiagnoseCalibration(unittest.TestCase):
    def test_timing_window_contains_nearest_and_declared_frames(self):
        self.assertEqual(window(0, 250, 333), (0, 0, 1))
        self.assertEqual(window(1000, 250, 333), (3, 4, 5))
        self.assertEqual(window(125, 250, 0), (1, 1, 1))

    def test_measurement_tolerance_and_terminal_overlap(self):
        row = dict(observed_pct=50, envelope_min=56, envelope_max=92, ended_in_window=0)
        self.assertEqual(classify(row, 5), "engine_hp_high")
        self.assertEqual(classify(row, 6), "within_envelope")
        row["ended_in_window"] = 1
        self.assertEqual(classify(row, 5), "terminal_overlap")

    def test_first_persistent_gap_does_not_bridge_unavailable_evidence(self):
        data = [point(1, 500, "engine_hp_high"), point(0, 0, "engine_hp_high"),
                point(0, 1000, "within_envelope"), point(1, 1500, "terminal_overlap"),
                point(0, 2000, "engine_hp_high"), point(0, 3000, "engine_hp_high"),
                point(1, 5000, "engine_hp_high"), point(1, 9000, "engine_hp_high")]
        first, second = persistent(data, 2000)
        self.assertEqual((first["actor"], first["at_ms"], second["at_ms"]), (0, 2000, 3000))
        self.assertIsNone(persistent([point(0, 0, "engine_hp_high"),
                                       point(1, 1, "engine_hp_high")], 2000))

    def test_fixed_seed_and_no_label_input_and_model_event_aggregation(self):
        calls = []
        def fake_replay(_, request):
            calls.append(request)
            seed = request["seed"]
            frames = [{"tick": i, "actors": [{"hp": 80 if seed == 9 else 90, "max_hp": 100},
                                           {"hp": 100, "max_hp": 100}]} for i in range(13)]
            return {"seed": seed, "opening": {"schema":"jcc-s19-sim/1","tick_ms": 250,
                        "board":[{"actor":0,"name":"A","side":"board","at":"A1","star":1}],
                        "opponent":[{"actor":1,"name":"B","side":"opponent","at":"A1","star":1}]}, "duration_ms": 3000,
                    "outcome": "board", "replay": {"frames": frames, "casts": [
                        {"source": 1, "target": 0, "tick": 4}],
                        "hits": [{"source": 1, "target": 0, "tick": 4, "trigger": "cast",
                                  "school": "magic", "launched": 3, "before_defense": 50, "after_defense": 20,
                                  "flat_block": 5, "hp_lost": 20, "absorbed": 0}]}}
        req = {"seed": 9, "board": [{}], "opponent": [{}]}
        observations = [{"actor": 0, "at_ms": 0, "percent": 80},
                        {"actor": 0, "at_ms": 1000, "percent": 30},
                        {"actor": 0, "at_ms": 2000, "percent": 25}]
        with patch("diagnose_calibration.replay", side_effect=fake_replay):
            result = diagnose("unused", req, observations, 2, 333, 5, 2000)
        self.assertEqual([r["seed"] for r in calls], [9, 10])
        self.assertEqual(req["seed"], 9)
        self.assertTrue(all("actual" not in r and "health" not in r for r in calls))
        gap = result["first_persistent"]
        self.assertEqual(gap["first"]["at_ms"], 1000)
        self.assertEqual(gap["first"]["envelope_min"], 80)
        self.assertEqual(gap["confirmed_at"]["at_ms"], 2000)
        self.assertEqual(gap["model_events"]["mean_hits"][0]["hp_lost"], 20)
        self.assertTrue(gap["model_events"]["model_only"])

    def test_matrix_is_predeclared_not_outcome_selected(self):
        case = json.loads((ROOT / "examples/observed-timed.json").read_text())
        variants = list(scenarios(case["request"], True))
        self.assertEqual(len(variants), 8)
        self.assertEqual(variants[0][1], case["request"])
        self.assertEqual({v["opponent"][1]["at"] for _,v in variants}, {"D6","C6"})
        self.assertEqual({v["seed"] for _,v in variants}, {9000})


if __name__ == "__main__":
    unittest.main()
