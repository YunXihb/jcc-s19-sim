"""CAL-01 match-grouped split isolation, label-free freeze, and tamper rejection tests."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import freeze_forecast as ff


def _resolve_binary() -> Path | None:
    for candidate in (
        ROOT / "target" / "release" / "jcc-s19-sim",
        ROOT / "target" / "debug" / "jcc-s19-sim",
    ):
        if candidate.is_file():
            return candidate
    return None


def _base_request() -> dict:
    return {
        "profile": "jcc-19.4",
        "round": "2-1",
        "star": 1,
        "board": [{"hero": "亚索", "at": "A4"}],
        "opponent": [{"hero": "布隆", "at": "A4"}],
    }


def _mock_sampler(req, runs, seed, prof):
    return {
        "opening": {
            "version": "0.1.0",
            "upstream": "test-upstream",
            "request": {**req, "profile": prof, "seed": seed},
        },
        "first_seed": seed,
        "runs": runs,
        "totals": {
            "board_wins": runs - runs // 4,
            "opponent_wins": runs // 4,
            "double_ko": 0,
            "timeout": 0,
            "actors": [
                {"cast_runs": runs, "first_attack_targets": {"1": runs}},
                {"cast_runs": runs, "first_attack_targets": {"0": runs}},
            ],
        },
        "board_win_rate": (runs - runs // 4) / runs,
        "mean_duration_ms": 15000.0,
        "mean_damage_by_actor": [2000.0, 800.0],
        "mean_first_cast_ms_by_actor": [3000.0, 5000.0],
    }


class ForecastFreezeAndSplitGuard(unittest.TestCase):
    def setUp(self):
        self.splits = json.loads(ff.DEFAULT_SPLITS.read_text(encoding="utf-8"))
        self.observations = json.loads(ff.DEFAULT_OBSERVATIONS.read_text(encoding="utf-8"))

    def test_repo_splits_matches_observations_and_has_zero_blind_holdouts(self):
        summary = ff.validate_splits(self.splits, self.observations)
        self.assertTrue(summary["ok"])
        self.assertEqual(summary["total_matches"], 5)
        self.assertEqual(summary["total_clips"], 11)
        self.assertEqual(summary["total_rounds"], 27)
        self.assertEqual(summary["retrospective_rounds"], 27)
        # Critical CAL-01 invariant: none of the 5 retrospective recordings masquerade as blind holdout.
        self.assertEqual(summary["blind_holdout_matches"], 0)
        self.assertEqual(summary["blind_holdout_rounds"], 0)
        self.assertEqual(summary["matches_by_split"], {"debug": 4, "recognition_holdout": 1})
        self.assertEqual(summary["reconstructed_by_purpose"], {"debug": 4, "post_match_review": 1})

    def test_rejects_duplicate_clips_and_cross_group_matches(self):
        # 1. Duplicate match_id across debug and blind_holdout in splits.json.
        dup_match = deepcopy(self.splits)
        dup_match["matches"].append({
            "match_id": "cola12",
            "label": "重复场次",
            "patch_id": "19.19.4",
            "patch_confidence": "verified",
            "prediction_split": "blind_holdout",
            "retrospective": False,
            "clips": [{"clip": "Z9", "file": "z9.mp4", "purpose": "blind_holdout"}],
            "rounds": [{"clip": "Z9", "stage": "3-1", "purpose": "blind_holdout", "reconstructed": True}],
        })
        with self.assertRaisesRegex(ValueError, "重复的原始对局"):
            ff.validate_splits(dup_match)

        # 2. Same original video URL given a fake second match_id.
        dup_url = deepcopy(self.splits)
        dup_url["matches"].append({
            "match_id": "cola12_alias",
            "label": "同链接伪新局",
            "url": self.splits["matches"][0]["url"],
            "patch_id": "19.19.4",
            "patch_confidence": "verified",
            "prediction_split": "blind_holdout",
            "retrospective": False,
            "clips": [{"clip": "Z8", "file": "z8.mp4", "purpose": "blind_holdout"}],
            "rounds": [{"clip": "Z8", "stage": "3-2", "purpose": "blind_holdout", "reconstructed": True}],
        })
        with self.assertRaisesRegex(ValueError, "原始录播链接重复"):
            ff.validate_splits(dup_url)

        # 3. Overlapping clips within the same match duplicating one stage.
        dup_stage = deepcopy(self.splits)
        dup_stage["matches"][0]["rounds"].append({
            "clip": "B",
            "stage": "2-1",
            "purpose": "debug",
            "reconstructed": False,
            "has_post_match_info": False,
        })
        with self.assertRaisesRegex(ValueError, "重复回合"):
            ff.validate_splits(dup_stage)

        # 4. Manifest trying to freeze an existing debug match as blind_holdout.
        cross_manifest = {
            "entries": [{
                "id": "leak-1",
                "match_id": "cola12",
                "stage": "3-5",
                "patch_id": "19.19.4",
                "patch_confidence": "verified",
                "request": _base_request(),
            }]
        }
        with self.assertRaisesRegex(ValueError, "跨组重复对局"):
            ff.freeze_manifest(cross_manifest, split="blind_holdout", splits_doc=self.splits, sampler=_mock_sampler)

        # 5. Manifest with two clips covering the same (match_id, stage).
        overlap_manifest = {
            "entries": [
                {"id": "r1", "match_id": "new_m1", "clip": "clip1", "stage": "2-1",
                 "patch_id": "19.19.4", "patch_confidence": "verified", "request": _base_request()},
                {"id": "r2", "match_id": "new_m1", "clip": "clip2", "stage": "2-1",
                 "patch_id": "19.19.4", "patch_confidence": "verified", "request": _base_request()},
            ]
        }
        with self.assertRaisesRegex(ValueError, "重复回合"):
            ff.freeze_manifest(overlap_manifest, split="blind_holdout", splits_doc=self.splits, sampler=_mock_sampler)

        # 6. Known debug/holdout clip ID reused under a fake new match_id without URL.
        clip_leak = {
            "entries": [{
                "id": "leak-clip",
                "match_id": "brand_new_match",
                "clip": "H",
                "stage": "3-1",
                "patch_id": "19.19.4",
                "patch_confidence": "verified",
                "request": _base_request(),
            }]
        }
        with self.assertRaisesRegex(ValueError, "跨组或错绑片段"):
            ff.freeze_manifest(clip_leak, split="blind_holdout", splits_doc=self.splits, sampler=_mock_sampler)

        # 7. Same video URL differing only by trailing slash / query string is still blocked.
        url_variant = {
            "entries": [{
                "id": "leak-url",
                "match_id": "brand_new_match_2",
                "url": "https://www.bilibili.com/video/BV19NywzXET1?t=120",
                "stage": "3-2",
                "patch_id": "19.19.4",
                "patch_confidence": "verified",
                "request": _base_request(),
            }]
        }
        with self.assertRaisesRegex(ValueError, "跨组重复录播链接"):
            ff.freeze_manifest(url_variant, split="blind_holdout", splits_doc=self.splits, sampler=_mock_sampler)

    def test_rejects_embedded_labels_retrospective_and_future_timed_items_in_blind(self):
        # 1. Embedded label field inside input manifest (including mixed-case keys).
        with_actual = {
            "entries": [{
                "id": "bad-label",
                "match_id": "new_m2",
                "stage": "2-1",
                "patch_id": "19.19.4",
                "patch_confidence": "verified",
                "request": _base_request(),
                "Actual": {"OUTCOME": "board"},
            }]
        }
        with self.assertRaisesRegex(ValueError, "禁止的真实标签字段"):
            ff.freeze_manifest(with_actual, split="blind_holdout", sampler=_mock_sampler)

        # 2. Future mid-combat timed_items in blind_holdout is rejected.
        timed_req = _base_request()
        timed_req["board"][0]["timed_items"] = [{"at_ms": 1500, "item": "反曲之弓"}]
        future_manifest = {
            "entries": [{
                "id": "future-gear",
                "match_id": "new_m3",
                "stage": "2-1",
                "patch_id": "19.19.4",
                "patch_confidence": "verified",
                "request": timed_req,
            }]
        }
        with self.assertRaisesRegex(ValueError, "timed_items"):
            ff.freeze_manifest(future_manifest, split="blind_holdout", sampler=_mock_sampler)

        # Same timed_items IS allowed when explicitly routed to post_match_review.
        post_frozen = ff.freeze_manifest(
            future_manifest, split="post_match_review", sampler=_mock_sampler,
            frozen_at="2026-12-31T00:00:00Z",
        )
        self.assertEqual(post_frozen["split"], "post_match_review")

        # 3. Omitted patch_confidence, missing patch_id, low confidence, or retrospective flag are rejected.
        omitted_patch = {
            "entries": [{
                "id": "omitted-patch",
                "match_id": "new_m4",
                "stage": "2-1",
                "request": _base_request(),
            }]
        }
        with self.assertRaisesRegex(ValueError, "patch_id"):
            ff.freeze_manifest(omitted_patch, split="blind_holdout", sampler=_mock_sampler)

        omitted_conf = deepcopy(omitted_patch)
        omitted_conf["entries"][0]["patch_id"] = "19.19.4"
        with self.assertRaisesRegex(ValueError, "patch_confidence"):
            ff.freeze_manifest(omitted_conf, split="blind_holdout", sampler=_mock_sampler)

        low_patch = deepcopy(omitted_conf)
        low_patch["entries"][0]["patch_confidence"] = "low"
        with self.assertRaisesRegex(ValueError, "patch_confidence"):
            ff.freeze_manifest(low_patch, split="blind_holdout", sampler=_mock_sampler)

        retro = deepcopy(low_patch)
        retro["entries"][0]["patch_confidence"] = "verified"
        retro["entries"][0]["retrospective"] = True
        with self.assertRaisesRegex(ValueError, "回顾性样本"):
            ff.freeze_manifest(retro, split="blind_holdout", sampler=_mock_sampler)

        # 4. Existing observed-timed case cannot be relabeled blind_holdout in splits.json.
        bad_splits = deepcopy(self.splits)
        bad_splits["matches"][4]["prediction_split"] = "blind_holdout"
        bad_splits["matches"][4]["retrospective"] = False
        bad_splits["matches"][4]["patch_confidence"] = "verified"
        bad_splits["matches"][4]["rounds"][0]["purpose"] = "blind_holdout"
        bad_splits["matches"][4]["rounds"][0]["has_post_match_info"] = False
        with self.assertRaisesRegex(ValueError, "timed_items"):
            ff.validate_splits(bad_splits)

    def test_rejects_post_freeze_tampering_and_backdated_labels(self):
        manifest = {
            "entries": [{
                "id": "m10-2-1",
                "match_id": "synth_m10",
                "stage": "2-1",
                "patch_id": "19.19.4-S20",
                "patch_confidence": "verified",
                "request": _base_request(),
            }]
        }
        frozen = ff.freeze_manifest(
            manifest,
            split="blind_holdout",
            default_runs=16,
            default_first_seed=20000,
            sampler=_mock_sampler,
            frozen_at="2026-12-31T01:00:00Z",
        )
        labels = {
            "schema": ff.LABELS_SCHEMA,
            "unsealed_at": "2026-12-31T02:00:00Z",
            "retrospective": False,
            "labels": [{
                "id": "m10-2-1",
                "match_id": "synth_m10",
                "stage": "2-1",
                "actual": {"outcome": "board", "duration_ms": 14500},
            }],
        }
        # Clean forecast scores cleanly.
        scored = ff.score_forecast(frozen, labels, splits_doc=self.splits)
        self.assertEqual(scored["unique_matches"], 1)
        self.assertEqual(scored["scored_rounds"], 1)

        # Mutate any sensitive field after freeze -> rejected immediately.
        mutations = [
            ("outcome_prob", lambda f: f["items"][0]["prediction"]["outcome_probabilities"].__setitem__("board", 1.0)),
            ("mean_duration", lambda f: f["items"][0]["prediction"].__setitem__("mean_duration_ms", 14500.0)),
            ("first_seed", lambda f: f["items"][0].__setitem__("first_seed", 20001)),
            ("runs", lambda f: f["items"][0].__setitem__("runs", 32)),
            ("frozen_at", lambda f: f.__setitem__("frozen_at", "2026-12-31T00:00:00Z")),
            ("request_hero", lambda f: f["items"][0]["request"]["board"][0].__setitem__("hero", "凯南")),
            ("model_profile", lambda f: f["model"].__setitem__("profile", "tft-19.1c")),
        ]
        for name, mut in mutations:
            with self.subTest(tamper=name):
                bad = deepcopy(frozen)
                mut(bad)
                with self.assertRaisesRegex(ValueError, "篡改|改动"):
                    ff.score_forecast(bad, labels, splits_doc=self.splits)

        # Omitted unsealed_at in blind_holdout -> rejected.
        no_unseal = deepcopy(labels)
        del no_unseal["unsealed_at"]
        with self.assertRaisesRegex(ValueError, "unsealed_at"):
            ff.score_forecast(frozen, no_unseal, splits_doc=self.splits)

        # Backdated unseal timestamp before freeze -> rejected.
        early_labels = deepcopy(labels)
        early_labels["unsealed_at"] = "2026-12-31T00:30:00Z"
        with self.assertRaisesRegex(ValueError, "拆封时间早于预测冻结时间"):
            ff.score_forecast(frozen, early_labels, splits_doc=self.splits)

        # Retrospective label set used on blind_holdout -> rejected.
        retro_labels = deepcopy(labels)
        retro_labels["retrospective"] = True
        with self.assertRaisesRegex(ValueError, "回顾性标签"):
            ff.score_forecast(frozen, retro_labels, splits_doc=self.splits)

    def test_end_to_end_live_freeze_and_match_grouped_scoring(self):
        binary = _resolve_binary()
        req1 = _base_request()
        req2 = {
            "profile": "jcc-19.4",
            "round": "2-2",
            "star": 1,
            "board": [{"hero": "安妮", "at": "D4"}],
            "opponent": [
                {"hero": "布隆", "at": "A4", "star": 2},
                {"hero": "烬", "at": "D4", "star": 2},
            ],
        }
        manifest = {
            "entries": [
                {"id": "s1-2-1", "match_id": "synth_match_1", "stage": "2-1",
                 "patch_id": "19.19.4-S20", "patch_confidence": "verified", "request": req1},
                {"id": "s1-2-2", "match_id": "synth_match_1", "stage": "2-2",
                 "patch_id": "19.19.4-S20", "patch_confidence": "verified", "request": req2},
                {"id": "s2-2-1", "match_id": "synth_match_2", "stage": "2-1",
                 "patch_id": "19.19.4-S20", "patch_confidence": "verified", "request": req1},
            ]
        }
        frozen = ff.freeze_manifest(
            manifest,
            split="blind_holdout",
            profile="jcc-19.4",
            default_runs=16,
            default_first_seed=30000,
            splits_doc=self.splits,
            binary=binary if binary else ff.DEFAULT_BINARY,
            sampler=None if binary else _mock_sampler,
            frozen_at="2026-12-31T01:00:00Z",
        )
        self.assertEqual(frozen["unique_matches"], 2)
        self.assertEqual(frozen["item_count"], 3)
        self.assertEqual(ff.find_forbidden_label_keys(frozen), [])

        labels = {
            "schema": ff.LABELS_SCHEMA,
            "unsealed_at": "2026-12-31T02:00:00Z",
            "retrospective": False,
            "labels": [
                {
                    "id": "s1-2-1", "match_id": "synth_match_1", "stage": "2-1",
                    "actual": {
                        "outcome": "board",
                        "duration_ms": 18000,
                        "units": [{"actor": 0, "damage": 2400, "first_cast_ms": 2750, "first_attack_target": 1}],
                    },
                },
                {
                    "id": "s1-2-2", "match_id": "synth_match_1", "stage": "2-2",
                    "actual": {
                        "outcome": "opponent",
                        "duration_ms": 8000,
                        "units": [{"actor": 0, "damage": 400}],
                    },
                },
                {
                    "id": "s2-2-1", "match_id": "synth_match_2", "stage": "2-1",
                    "actual": {
                        "outcome": "opponent",
                        "duration_ms": None,
                        "units": [{"actor": 0, "damage": 1800}],
                    },
                },
            ],
        }
        report = ff.score_forecast(frozen, labels, splits_doc=self.splits)
        self.assertEqual(report["unique_matches"], 2)
        self.assertEqual(report["scored_rounds"], 3)
        self.assertEqual(report["model_status"], "experimental")
        self.assertFalse(report["meets_g4_blind_sample_size"])
        self.assertEqual(report["duration"]["valid"], 2)
        self.assertEqual(report["duration"]["missing"], 1)
        self.assertAlmostEqual(report["duration"]["missing_rate"], 1 / 3)
        self.assertEqual(report["damage"]["valid"], 3)
        self.assertEqual(report["first_cast"]["valid"], 1)
        self.assertEqual(report["first_attack_target"]["valid"], 1)
        self.assertAlmostEqual(report["baselines"]["uniform_50_50_brier"], 0.5)
        self.assertGreaterEqual(len(report["counterexamples"]), 1)


if __name__ == "__main__":
    unittest.main()
