#!/usr/bin/env python3
"""Match-grouped split validator, label-free forecast freezer, and tamper-checked scorer (CAL-01).

Enforces ADR-003:
- Original matches (`match_id`) never cross split boundaries.
- Retrospective recordings and mid-combat `timed_items` cannot enter `blind_holdout`.
- Forecasts are computed and SHA-256 sealed from label-free opening requests before scoring.
- Scoring reads a separate label file, rejects tampered forecasts, and reports both round-level
  and match-grouped G4 metrics alongside simple baselines.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import datetime as dt
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
import sys
from typing import Any
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SPLITS = ROOT / "data" / "splits.json"
DEFAULT_OBSERVATIONS = ROOT / "data" / "observations.json"
DEFAULT_BINARY = ROOT / "target" / "release" / "jcc-s19-sim"

SPLITS_SCHEMA = "jcc-splits/1"
FORECAST_SCHEMA = "jcc-frozen-forecast/1"
LABELS_SCHEMA = "jcc-labels/1"

VALID_PREDICTION_SPLITS = ("debug", "recognition_holdout", "blind_holdout", "post_match_review")
VALID_CLIP_PURPOSES = ("debug", "recognition_holdout", "blind_holdout", "post_match_review", "negative_control")
VALID_ROUND_PURPOSES = ("debug", "recognition_holdout", "blind_holdout", "post_match_review")
VALID_PATCH_CONFIDENCE = ("verified", "medium", "low", "unknown")
OUTCOME_ORDER = ("board", "opponent", "double_ko", "timeout")

FORBIDDEN_INPUT_KEYS = frozenset({
    "actual",
    "actuals",
    "outcome",
    "observed",
    "observed_outcome",
    "label",
    "labels",
    "ground_truth",
    "measured_duration_ms",
    "measured_damage",
    "health_readings",
})


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_utc(ts: str) -> dt.datetime:
    if not isinstance(ts, str) or not ts.strip():
        raise ValueError("时间戳必须为非空 ISO-8601 字符串")
    text = ts.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed = dt.datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        raise ValueError(f"时间戳缺少时区信息: {ts}")
    return parsed.astimezone(dt.timezone.utc)


def canonical_json(obj: Any) -> bytes:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def canonical_sha256(obj: Any) -> str:
    return hashlib.sha256(canonical_json(obj)).hexdigest()


def git_info(root: Path = ROOT) -> dict[str, Any]:
    try:
        head = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=root, text=True, stderr=subprocess.DEVNULL
        ).strip()
        dirty = bool(
            subprocess.check_output(
                ["git", "status", "--porcelain"], cwd=root, text=True, stderr=subprocess.DEVNULL
            ).strip()
        )
        return {"git_head": head, "git_dirty": dirty}
    except (OSError, subprocess.SubprocessError):
        return {"git_head": None, "git_dirty": None}


def has_timed_items(request: dict[str, Any]) -> bool:
    for side in ("board", "opponent"):
        for unit in request.get(side) or ():
            if isinstance(unit, dict) and unit.get("timed_items"):
                return True
    return False


def normalize_url(url: str | None) -> str | None:
    if not url or not isinstance(url, str):
        return None
    raw = url.strip()
    if not raw:
        return None
    parts = urlsplit(raw)
    if parts.scheme and parts.netloc:
        path = parts.path.rstrip("/")
        return f"{parts.scheme.lower()}://{parts.netloc.lower()}{path}"
    return raw.rstrip("/")


def find_forbidden_label_keys(obj: Any, path: str = "") -> list[str]:
    hits: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            sub = f"{path}.{k}" if path else str(k)
            if str(k).lower() in FORBIDDEN_INPUT_KEYS:
                hits.append(sub)
            hits.extend(find_forbidden_label_keys(v, sub))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            hits.extend(find_forbidden_label_keys(item, f"{path}[{idx}]"))
    return hits


def _load_case_request(case_ref: str, root: Path = ROOT) -> dict[str, Any] | None:
    if "#" in case_ref:
        file_part, frag = case_ref.split("#", 1)
        data = json.loads((root / file_part).read_text(encoding="utf-8"))
        parts = frag.split("/")
        if len(parts) == 2 and parts[0] == "cases":
            return data["cases"][int(parts[1])]["payload"]["request"]
        raise ValueError(f"无法解析 case_ref 片段: {case_ref}")
    data = json.loads((root / case_ref).read_text(encoding="utf-8"))
    return data["request"]


def validate_splits(
    splits: dict[str, Any],
    observations: dict[str, Any] | None = None,
    *,
    root: Path = ROOT,
) -> dict[str, Any]:
    """Validate match-level split isolation, blind purity, and observations alignment."""
    if splits.get("schema") != SPLITS_SCHEMA:
        raise ValueError(f"splits schema 必须为 {SPLITS_SCHEMA}")
    matches = splits.get("matches")
    if not isinstance(matches, list):
        raise ValueError("splits.matches 必须为列表")

    seen_matches: dict[str, str] = {}
    seen_urls: dict[str, str] = {}
    seen_clips: dict[str, str] = {}
    seen_clip_files: dict[str, str] = {}
    seen_round_keys: set[tuple[str, str]] = set()
    obs_round_keys: set[tuple[str, str]] = set()

    matches_by_split: dict[str, int] = defaultdict(int)
    rounds_by_purpose: dict[str, int] = defaultdict(int)
    reconstructed_by_purpose: dict[str, int] = defaultdict(int)
    retrospective_rounds = 0

    for m in matches:
        match_id = m.get("match_id")
        split = m.get("prediction_split")
        patch_conf = m.get("patch_confidence")
        retro = bool(m.get("retrospective", False))
        url = m.get("url")

        if not match_id or not isinstance(match_id, str):
            raise ValueError("存在缺失或非法的 match_id")
        if split not in VALID_PREDICTION_SPLITS:
            raise ValueError(f"对局 {match_id} 的 prediction_split 非法: {split}")
        if patch_conf not in VALID_PATCH_CONFIDENCE:
            raise ValueError(f"对局 {match_id} 的 patch_confidence 非法: {patch_conf}")
        if match_id in seen_matches:
            raise ValueError(
                f"重复的原始对局 match_id={match_id}（已归属 {seen_matches[match_id]}，冲突分组 {split}）"
            )
        seen_matches[match_id] = split
        norm_url = normalize_url(url)
        if norm_url:
            if norm_url in seen_urls and seen_urls[norm_url] != match_id:
                raise ValueError(f"原始录播链接重复归属不同对局: {url} ({seen_urls[norm_url]} vs {match_id})")
            seen_urls[norm_url] = match_id

        if split == "blind_holdout":
            if retro:
                raise ValueError(f"回顾性对局 {match_id} 不允许进入 blind_holdout")
            if patch_conf != "verified":
                raise ValueError(f"盲测对局 {match_id} 的 patch_confidence 必须为 verified，当前为 {patch_conf}")

        matches_by_split[split] += 1

        match_clips: set[str] = set()
        for clip_row in m.get("clips") or ():
            cid = clip_row.get("clip")
            cfile = clip_row.get("file")
            cpurpose = clip_row.get("purpose")
            if not cid or cpurpose not in VALID_CLIP_PURPOSES:
                raise ValueError(f"对局 {match_id} 存在非法片段定义: {clip_row}")
            if cid in seen_clips:
                raise ValueError(f"片段编号 {cid} 重复出现在 {seen_clips[cid]} 与 {match_id}")
            if cfile and cfile in seen_clip_files:
                raise ValueError(f"视频文件 {cfile} 重复归属 {seen_clip_files[cfile]} 与 {match_id}")
            if cpurpose == "blind_holdout" and split != "blind_holdout":
                raise ValueError(f"非盲测对局 {match_id}({split}) 下的片段 {cid} 不允许标记为 blind_holdout")
            seen_clips[cid] = match_id
            if cfile:
                seen_clip_files[cfile] = match_id
            match_clips.add(cid)

        for r in m.get("rounds") or ():
            cid = r.get("clip")
            stage = r.get("stage")
            purpose = r.get("purpose")
            has_post = bool(r.get("has_post_match_info", False))
            reconstructed = bool(r.get("reconstructed", False))
            if cid not in match_clips:
                raise ValueError(f"对局 {match_id} 回合 {stage} 引用了未登记片段 {cid}")
            if not stage or purpose not in VALID_ROUND_PURPOSES:
                raise ValueError(f"对局 {match_id} 回合定义非法: {r}")
            rkey = (match_id, stage)
            if rkey in seen_round_keys:
                raise ValueError(f"同一原始对局出现重复回合（疑似重叠切片重复计入）: {match_id}/{stage}")
            seen_round_keys.add(rkey)
            obs_round_keys.add((cid, stage))

            # Split isolation at round level.
            if purpose == "blind_holdout":
                if split != "blind_holdout" or retro or has_post or patch_conf != "verified":
                    raise ValueError(
                        f"回合 {match_id}/{stage} 不满足盲测准入条件（split={split}, retro={retro}, post={has_post}, patch={patch_conf}）"
                    )
            elif purpose == "debug" and split == "blind_holdout":
                raise ValueError(f"盲测对局 {match_id} 中不允许混入 debug 回合 {stage}")
            if has_post and purpose != "post_match_review":
                raise ValueError(f"含事后信息的回合 {match_id}/{stage} 必须标记为 post_match_review")

            case_ref = r.get("case_ref")
            if case_ref:
                req = _load_case_request(case_ref, root=root)
                if req is not None and has_timed_items(req):
                    if purpose == "blind_holdout":
                        raise ValueError(f"回合 {match_id}/{stage} 含未来中途穿装 timed_items，禁止归入 blind_holdout")
                    if not has_post or purpose != "post_match_review":
                        raise ValueError(f"含 timed_items 的案例 {case_ref} 必须标明 has_post_match_info=true 与 post_match_review")

            rounds_by_purpose[purpose] += 1
            if reconstructed:
                reconstructed_by_purpose[purpose] += 1
            if retro:
                retrospective_rounds += 1

    # Cross-check against data/observations.json if provided.
    if observations is not None:
        obs_sources = {s["id"] for s in observations.get("sources") or ()}
        split_sources = {m.get("source_id") for m in matches if m.get("source_id")}
        missing_sources = sorted(obs_sources - split_sources)
        if missing_sources:
            raise ValueError(f"splits.json 遗漏 observations.json 来源: {missing_sources}")

        for cid, clip_meta in (observations.get("clips") or {}).items():
            if cid not in seen_clips:
                raise ValueError(f"splits.json 遗漏 observations.json 片段: {cid}")
            expected_source = clip_meta["source"]
            match_obj = next(m for m in matches if m["match_id"] == seen_clips[cid])
            if match_obj.get("source_id") != expected_source:
                raise ValueError(
                    f"片段 {cid} 的归属来源不一致: splits={match_obj.get('source_id')} vs observations={expected_source}"
                )

        obs_pairs = {(r["clip"], r["stage"]) for r in observations.get("rounds") or ()}
        if obs_pairs != obs_round_keys:
            missing_r = sorted(obs_pairs - obs_round_keys)
            extra_r = sorted(obs_round_keys - obs_pairs)
            raise ValueError(f"splits.json 与 observations.json 回合列表不一致: 缺少 {missing_r}，多余 {extra_r}")

    return {
        "ok": True,
        "schema": SPLITS_SCHEMA,
        "total_matches": len(matches),
        "total_clips": len(seen_clips),
        "total_rounds": len(seen_round_keys),
        "retrospective_rounds": retrospective_rounds,
        "matches_by_split": dict(sorted(matches_by_split.items())),
        "rounds_by_purpose": dict(sorted(rounds_by_purpose.items())),
        "reconstructed_by_purpose": dict(sorted(reconstructed_by_purpose.items())),
        "blind_holdout_matches": matches_by_split.get("blind_holdout", 0),
        "blind_holdout_rounds": rounds_by_purpose.get("blind_holdout", 0),
    }


def run_sample(
    request: dict[str, Any],
    *,
    runs: int,
    seed: int,
    profile: str | None = None,
    binary: Path = DEFAULT_BINARY,
) -> dict[str, Any]:
    """Run `jcc-s19-sim sample` on a label-free opening request."""
    if not binary.is_file():
        raise FileNotFoundError(f"未找到可执行文件 {binary}，请先构建 release 二进制")
    req_copy = json.loads(json.dumps(request))
    if profile is not None:
        req_copy.pop("version", None)
        req_copy["profile"] = profile
    cmd = [str(binary), "sample", "-", str(runs), "--seed", str(seed)]
    proc = subprocess.run(
        cmd,
        cwd=ROOT,
        input=json.dumps(req_copy, ensure_ascii=False).encode("utf-8"),
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip() or proc.stdout.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"采样推演失败: {err}")
    return json.loads(proc.stdout.decode("utf-8"))


def summarize_sample(sample_out: dict[str, Any]) -> dict[str, Any]:
    """Extract compact deterministic prediction summary from `jcc-s19-sim sample`."""
    runs = int(sample_out["runs"])
    totals = sample_out["totals"]
    counts = {
        "board": int(totals["board_wins"]),
        "opponent": int(totals["opponent_wins"]),
        "double_ko": int(totals["double_ko"]),
        "timeout": int(totals["timeout"]),
    }
    probs = {k: counts[k] / runs for k in OUTCOME_ORDER}
    majority_outcome = next((k for k in OUTCOME_ORDER if counts[k] * 2 > runs), None)
    actors = []
    for idx, actor_row in enumerate(totals["actors"]):
        targets = {
            str(tgt): int(cnt) / runs
            for tgt, cnt in sorted((actor_row.get("first_attack_targets") or {}).items(), key=lambda kv: int(kv[0]))
        }
        actors.append({
            "actor": idx,
            "mean_damage": float(sample_out["mean_damage_by_actor"][idx]),
            "mean_first_cast_ms": sample_out["mean_first_cast_ms_by_actor"][idx],
            "cast_rate": int(actor_row["cast_runs"]) / runs,
            "first_attack_target_prob": targets,
        })
    return {
        "outcome_counts": counts,
        "outcome_probabilities": probs,
        "majority_outcome": majority_outcome,
        "has_majority": majority_outcome is not None,
        "board_win_rate": float(sample_out["board_win_rate"]),
        "mean_duration_ms": float(sample_out["mean_duration_ms"]),
        "actors": actors,
    }


def _check_cross_group_against_splits(
    entries: list[dict[str, Any]],
    target_split: str,
    splits_doc: dict[str, Any] | None,
) -> None:
    if splits_doc is None:
        return
    known_match_split = {m["match_id"]: m["prediction_split"] for m in splits_doc.get("matches") or ()}
    known_url_match: dict[str, str] = {}
    known_clip_match: dict[str, str] = {}
    for m in splits_doc.get("matches") or ():
        nurl = normalize_url(m.get("url"))
        if nurl:
            known_url_match[nurl] = m["match_id"]
        for c in m.get("clips") or ():
            if c.get("clip"):
                known_clip_match[str(c["clip"])] = m["match_id"]
    for entry in entries:
        mid = entry["match_id"]
        if mid in known_match_split and known_match_split[mid] != target_split:
            raise ValueError(
                f"跨组重复对局被拒绝: match_id={mid} 已在 splits.json 中归属 {known_match_split[mid]}，不能冻结为 {target_split}"
            )
        nurl = normalize_url(entry.get("url"))
        if nurl and nurl in known_url_match:
            existing_mid = known_url_match[nurl]
            if known_match_split[existing_mid] != target_split:
                raise ValueError(
                    f"跨组重复录播链接被拒绝: {entry.get('url')} 已归属 {existing_mid}({known_match_split[existing_mid]})，不能冻结为 {target_split}"
                )
        clip = entry.get("clip")
        if clip and str(clip) in known_clip_match:
            existing_mid = known_clip_match[str(clip)]
            if known_match_split[existing_mid] != target_split or existing_mid != mid:
                raise ValueError(
                    f"跨组或错绑片段被拒绝: clip={clip} 已归属 {existing_mid}({known_match_split[existing_mid]})，不能用于 {mid}({target_split})"
                )


def freeze_manifest(
    manifest: dict[str, Any],
    *,
    split: str = "blind_holdout",
    profile: str = "jcc-19.4",
    default_runs: int = 256,
    default_first_seed: int = 10000,
    splits_doc: dict[str, Any] | None = None,
    binary: Path = DEFAULT_BINARY,
    sampler=None,
    frozen_at: str | None = None,
) -> dict[str, Any]:
    """Validate label-free inputs, run deterministic predictions, and seal with SHA-256."""
    if split not in VALID_PREDICTION_SPLITS:
        raise ValueError(f"非法 split: {split}")
    entries = manifest.get("entries")
    if not isinstance(entries, list) or not entries:
        raise ValueError("输入清单必须包含非空 entries 列表")
    if default_runs <= 0:
        raise ValueError("default_runs 必须为正整数")

    # Guard 1: reject embedded ground-truth labels anywhere in manifest.
    bad_keys = find_forbidden_label_keys(manifest)
    if bad_keys:
        raise ValueError(f"开局输入包含禁止的真实标签字段: {', '.join(bad_keys)}")

    # Guard 2: duplicate ids, overlapping clip rounds on same match, cross-group matches, future info.
    seen_ids: set[str] = set()
    seen_match_stages: set[tuple[str, str]] = set()
    match_splits: dict[str, str] = {}
    url_to_match: dict[str, str] = {}
    clip_to_match: dict[str, str] = {}

    for idx, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise ValueError(f"entries[{idx}] 必须为对象")
        eid = entry.get("id")
        mid = entry.get("match_id")
        stage = entry.get("stage")
        req = entry.get("request")
        entry_split = entry.get("split", split)
        patch_conf = entry.get("patch_confidence", "unknown")
        patch_id = entry.get("patch_id")
        retro = bool(entry.get("retrospective", False))
        url = entry.get("url")
        nurl = normalize_url(url)
        clip = entry.get("clip")

        if not eid or not mid or not stage or not isinstance(req, dict):
            raise ValueError(f"entries[{idx}] 缺少必填字段 id/match_id/stage/request")
        if entry_split != split:
            raise ValueError(f"条目 {eid} 声明分组 {entry_split} 与本次冻结目标 {split} 不一致")
        if eid in seen_ids:
            raise ValueError(f"条目 id 重复: {eid}")
        seen_ids.add(eid)
        if mid in match_splits and match_splits[mid] != entry_split:
            raise ValueError(f"同一对局 {mid} 在清单内跨越多个分组")
        match_splits[mid] = entry_split
        if nurl:
            if nurl in url_to_match and url_to_match[nurl] != mid:
                raise ValueError(f"同一录播链接 {url} 被拆成了两个不同 match_id: {url_to_match[nurl]} 与 {mid}")
            url_to_match[nurl] = mid
        if clip:
            cstr = str(clip)
            if cstr in clip_to_match and clip_to_match[cstr] != mid:
                raise ValueError(f"同一录像片段 {cstr} 被拆成了两个不同 match_id: {clip_to_match[cstr]} 与 {mid}")
            clip_to_match[cstr] = mid
        ms_key = (mid, stage)
        if ms_key in seen_match_stages:
            raise ValueError(f"同一原始对局出现重复回合（重复切片）: {mid}/{stage}")
        seen_match_stages.add(ms_key)

        if split == "blind_holdout":
            if retro:
                raise ValueError(f"条目 {eid} 标记为回顾性样本，禁止冻结为 blind_holdout")
            if not patch_id or not isinstance(patch_id, str) or not patch_id.strip():
                raise ValueError(f"盲测条目 {eid} 必须明确提供 patch_id")
            if patch_conf != "verified":
                raise ValueError(f"盲测条目 {eid} 的 patch_confidence 必须为 verified，当前为 {patch_conf}")
            if has_timed_items(req):
                raise ValueError(
                    f"盲测条目 {eid} 包含未来中途穿装 timed_items，禁止作为开局盲测，请改走 post_match_review"
                )

    _check_cross_group_against_splits(entries, split, splits_doc)

    # Run deterministic predictions.
    sample_fn = sampler or (lambda r, runs, seed, prof: run_sample(r, runs=runs, seed=seed, profile=prof, binary=binary))
    frozen_items: list[dict[str, Any]] = []
    model_version = None
    model_upstream = None

    for idx, entry in enumerate(entries):
        item_runs = int(entry.get("runs", default_runs))
        item_seed = int(entry.get("first_seed", default_first_seed + idx * item_runs))
        item_profile = entry.get("profile", profile)
        if item_runs <= 0:
            raise ValueError(f"条目 {entry['id']} 的 runs 必须为正整数")

        sample_out = sample_fn(entry["request"], item_runs, item_seed, item_profile)
        opening = sample_out.get("opening") or {}
        if model_version is None:
            model_version = opening.get("version")
            model_upstream = opening.get("upstream")
        canonical_req = opening.get("request") or entry["request"]
        if split == "blind_holdout" and has_timed_items(canonical_req):
            raise ValueError(f"条目 {entry['id']} 规范化后含 timed_items，禁止进入盲测")

        frozen_items.append({
            "id": entry["id"],
            "match_id": entry["match_id"],
            "stage": entry["stage"],
            "clip": entry.get("clip"),
            "url": entry.get("url"),
            "patch_id": entry.get("patch_id"),
            "patch_confidence": entry.get("patch_confidence", "unknown"),
            "profile": item_profile,
            "first_seed": item_seed,
            "runs": item_runs,
            "request_sha256": canonical_sha256(canonical_req),
            "request": canonical_req,
            "prediction": summarize_sample(sample_out),
        })

    payload = {
        "schema": FORECAST_SCHEMA,
        "frozen_at": frozen_at or utc_now(),
        "split": split,
        "model": {
            "profile": profile,
            "version": model_version,
            "upstream": model_upstream,
            **git_info(),
        },
        "seed_policy": {
            "default_first_seed": default_first_seed,
            "default_runs": default_runs,
        },
        "unique_matches": len({item["match_id"] for item in frozen_items}),
        "item_count": len(frozen_items),
        "items": frozen_items,
    }
    digest = canonical_sha256(payload)
    payload["integrity"] = {
        "algorithm": "sha256",
        "payload_sha256": digest,
    }
    return payload


def verify_forecast_integrity(forecast: dict[str, Any]) -> None:
    """Reject any post-freeze modification to a frozen forecast bundle."""
    if forecast.get("schema") != FORECAST_SCHEMA:
        raise ValueError(f"冻结预测 schema 必须为 {FORECAST_SCHEMA}")
    integrity = forecast.get("integrity")
    if not isinstance(integrity, dict) or integrity.get("algorithm") != "sha256":
        raise ValueError("冻结预测缺少 integrity.sha256 校验块")
    expected_digest = integrity.get("payload_sha256")
    body = {k: v for k, v in forecast.items() if k != "integrity"}
    actual_digest = canonical_sha256(body)
    if actual_digest != expected_digest:
        raise ValueError(
            f"冻结预测摘要校验失败：检测到预测后改动（expected={expected_digest}, actual={actual_digest}）"
        )
    for item in forecast.get("items") or ():
        if canonical_sha256(item["request"]) != item.get("request_sha256"):
            raise ValueError(f"条目 {item.get('id')} 的 request_sha256 与请求内容不一致")


def _brier(probs: dict[str, float], actual_outcome: str) -> float:
    return sum(
        (float(probs[name]) - (1.0 if name == actual_outcome else 0.0)) ** 2
        for name in OUTCOME_ORDER
    )


def score_forecast(
    forecast: dict[str, Any],
    labels_doc: dict[str, Any],
    *,
    splits_doc: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Score a verified frozen forecast against a separate label file without mutating it."""
    verify_forecast_integrity(forecast)
    if labels_doc.get("schema") != LABELS_SCHEMA:
        raise ValueError(f"标签文件 schema 必须为 {LABELS_SCHEMA}")

    split = forecast["split"]
    frozen_time = parse_utc(forecast["frozen_at"])
    unsealed_at = labels_doc.get("unsealed_at")
    if split == "blind_holdout":
        if unsealed_at is None:
            raise ValueError("盲测评分标签文件必须提供 unsealed_at 拆封时间")
        if parse_utc(unsealed_at) < frozen_time:
            raise ValueError(
                f"盲测标签拆封时间早于预测冻结时间（unsealed_at={unsealed_at} < frozen_at={forecast['frozen_at']}）"
            )
    if split == "blind_holdout" and labels_doc.get("retrospective"):
        raise ValueError("回顾性标签文件不允许用于 blind_holdout 评分")

    items = forecast["items"]
    if not isinstance(items, list) or not items:
        raise ValueError("冻结预测不含任何条目")
    _check_cross_group_against_splits(items, split, splits_doc)

    # Guard against duplicates & future info inside the forecast itself.
    seen_match_stages: set[tuple[str, str]] = set()
    for item in items:
        ms = (item["match_id"], item["stage"])
        if ms in seen_match_stages:
            raise ValueError(f"冻结预测内存在重复对局回合: {item['match_id']}/{item['stage']}")
        seen_match_stages.add(ms)
        if split == "blind_holdout":
            if item.get("patch_confidence") != "verified" or not item.get("patch_id"):
                raise ValueError(f"盲测冻结条目 {item['id']} 缺少已验证补丁元数据，拒绝评分")
            if has_timed_items(item["request"]):
                raise ValueError(f"盲测冻结条目 {item['id']} 含 timed_items，拒绝评分")

    raw_labels = labels_doc.get("labels")
    if not isinstance(raw_labels, list):
        raise ValueError("标签文件缺少 labels 列表")
    labels_by_id: dict[str, dict[str, Any]] = {}
    for row in raw_labels:
        lid = row.get("id")
        if not lid or lid in labels_by_id:
            raise ValueError(f"标签 id 缺失或重复: {lid}")
        labels_by_id[lid] = row

    brier_scores: list[float] = []
    brier_by_match: dict[str, list[float]] = defaultdict(list)
    baseline_board: list[float] = []
    baseline_opp: list[float] = []
    baseline_even: list[float] = []

    majority_total = 0
    majority_correct = 0
    no_majority_count = 0

    duration_abs_errors: list[float] = []
    duration_missing = 0

    damage_abs_errors: list[float] = []
    damage_nonzero_ape: list[float] = []
    damage_obs_total = 0

    first_cast_abs_errors: list[float] = []
    first_cast_obs_total = 0
    first_cast_uncast_pred = 0

    first_target_probs: list[float] = []
    first_target_obs_total = 0

    per_round: list[dict[str, Any]] = []
    counterexamples: list[dict[str, Any]] = []

    for item in items:
        iid = item["id"]
        if iid not in labels_by_id:
            raise ValueError(f"标签文件缺少冻结条目 {iid} 的实测记录")
        label_row = labels_by_id[iid]
        if label_row.get("match_id") and label_row["match_id"] != item["match_id"]:
            raise ValueError(f"条目 {iid} 的 match_id 与标签不一致")
        if label_row.get("stage") and label_row["stage"] != item["stage"]:
            raise ValueError(f"条目 {iid} 的 stage 与标签不一致")

        actual = label_row.get("actual")
        if not isinstance(actual, dict):
            raise ValueError(f"标签条目 {iid} 缺少 actual 对象")
        actual_outcome = actual.get("outcome")
        if actual_outcome not in OUTCOME_ORDER:
            raise ValueError(f"标签条目 {iid} 的 outcome 非法: {actual_outcome}")

        pred = item["prediction"]
        probs = pred["outcome_probabilities"]
        brier = _brier(probs, actual_outcome)
        brier_scores.append(brier)
        brier_by_match[item["match_id"]].append(brier)
        baseline_board.append(_brier({"board": 1.0, "opponent": 0.0, "double_ko": 0.0, "timeout": 0.0}, actual_outcome))
        baseline_opp.append(_brier({"board": 0.0, "opponent": 1.0, "double_ko": 0.0, "timeout": 0.0}, actual_outcome))
        baseline_even.append(_brier({"board": 0.5, "opponent": 0.5, "double_ko": 0.0, "timeout": 0.0}, actual_outcome))

        maj = pred.get("majority_outcome")
        if maj is None:
            no_majority_count += 1
            maj_hit = None
        else:
            majority_total += 1
            maj_hit = maj == actual_outcome
            if maj_hit:
                majority_correct += 1
            else:
                counterexamples.append({
                    "id": iid,
                    "match_id": item["match_id"],
                    "stage": item["stage"],
                    "predicted_majority": maj,
                    "actual_outcome": actual_outcome,
                    "observed_outcome_probability": probs[actual_outcome],
                    "brier": round(brier, 6),
                })

        dur_actual = actual.get("duration_ms")
        dur_err = None
        if dur_actual is None:
            duration_missing += 1
        else:
            dur_err = float(pred["mean_duration_ms"]) - float(dur_actual)
            duration_abs_errors.append(abs(dur_err))

        actors_pred = pred["actors"]
        unit_results = []
        seen_unit_actors: set[int] = set()
        for u in actual.get("units") or ():
            actor = int(u["actor"])
            if not (0 <= actor < len(actors_pred)) or actor in seen_unit_actors:
                raise ValueError(f"条目 {iid} 标签棋子索引 {actor} 越界或重复")
            seen_unit_actors.add(actor)
            ap = actors_pred[actor]
            u_out: dict[str, Any] = {"actor": actor}

            if u.get("damage") is not None:
                damage_obs_total += 1
                obs_dmg = float(u["damage"])
                err = float(ap["mean_damage"]) - obs_dmg
                damage_abs_errors.append(abs(err))
                u_out["damage_error"] = err
                if obs_dmg > 0:
                    damage_nonzero_ape.append(abs(err) / obs_dmg)

            if u.get("first_cast_ms") is not None:
                first_cast_obs_total += 1
                if ap["mean_first_cast_ms"] is None:
                    first_cast_uncast_pred += 1
                    u_out["first_cast_error_ms"] = None
                else:
                    err = float(ap["mean_first_cast_ms"]) - float(u["first_cast_ms"])
                    first_cast_abs_errors.append(abs(err))
                    u_out["first_cast_error_ms"] = err

            if u.get("first_attack_target") is not None:
                first_target_obs_total += 1
                prob = float((ap.get("first_attack_target_prob") or {}).get(str(int(u["first_attack_target"])), 0.0))
                first_target_probs.append(prob)
                u_out["first_attack_target_probability"] = prob

            unit_results.append(u_out)

        per_round.append({
            "id": iid,
            "match_id": item["match_id"],
            "stage": item["stage"],
            "actual_outcome": actual_outcome,
            "predicted_majority": maj,
            "majority_correct": maj_hit,
            "observed_outcome_probability": probs[actual_outcome],
            "brier": brier,
            "duration_error_ms": dur_err,
            "units": unit_results,
        })

    n_rounds = len(items)
    unique_matches = len(brier_by_match)
    match_weighted_brier = statistics.mean(statistics.mean(vals) for vals in brier_by_match.values())
    meets_blind_gate = split == "blind_holdout" and unique_matches >= 20

    return {
        "schema": "jcc-forecast-score/1",
        "split": split,
        "model_status": "blind_evaluated" if meets_blind_gate else "experimental",
        "meets_g4_blind_sample_size": meets_blind_gate,
        "frozen_at": forecast["frozen_at"],
        "forecast_sha256": forecast["integrity"]["payload_sha256"],
        "unique_matches": unique_matches,
        "scored_rounds": n_rounds,
        "mean_brier": statistics.mean(brier_scores),
        "match_weighted_brier": match_weighted_brier,
        "baselines": {
            "always_board_brier": statistics.mean(baseline_board),
            "always_opponent_brier": statistics.mean(baseline_opp),
            "uniform_50_50_brier": statistics.mean(baseline_even),
        },
        "majority": {
            "correct": majority_correct,
            "decided": majority_total,
            "no_majority": no_majority_count,
            "accuracy": (majority_correct / majority_total) if majority_total else None,
            "no_majority_rate": no_majority_count / n_rounds,
        },
        "duration": {
            "valid": len(duration_abs_errors),
            "missing": duration_missing,
            "missing_rate": duration_missing / n_rounds,
            "mae_ms": statistics.mean(duration_abs_errors) if duration_abs_errors else None,
        },
        "damage": {
            "valid": damage_obs_total,
            "mae": statistics.mean(damage_abs_errors) if damage_abs_errors else None,
            "median_nonzero_ape": statistics.median(damage_nonzero_ape) if damage_nonzero_ape else None,
        },
        "first_cast": {
            "valid": len(first_cast_abs_errors),
            "observed": first_cast_obs_total,
            "predicted_uncast": first_cast_uncast_pred,
            "mae_ms": statistics.mean(first_cast_abs_errors) if first_cast_abs_errors else None,
        },
        "first_attack_target": {
            "valid": first_target_obs_total,
            "mean_probability": statistics.mean(first_target_probs) if first_target_probs else None,
        },
        "counterexamples": counterexamples,
        "rounds": per_round,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CAL-01 分组校验、无标签预测冻结与独立评分工具")
    sub = parser.add_subparsers(dest="command", required=True)

    p_val = sub.add_parser("validate-splits", help="校验 data/splits.json 分组隔离与观测对齐")
    p_val.add_argument("--splits", type=Path, default=DEFAULT_SPLITS)
    p_val.add_argument("--observations", type=Path, default=DEFAULT_OBSERVATIONS)

    p_frz = sub.add_parser("freeze", help="从无标签开局清单运行推演并输出防篡改冻结预测")
    p_frz.add_argument("--inputs", type=Path, required=True, help="无标签开局清单 JSON")
    p_frz.add_argument("--output", type=Path, help="写入冻结预测 JSON 路径，缺省打印到标准输出")
    p_frz.add_argument("--split", choices=VALID_PREDICTION_SPLITS, default="blind_holdout")
    p_frz.add_argument("--profile", choices=("jcc-19.4", "tft-19.1c"), default="jcc-19.4")
    p_frz.add_argument("--runs", type=int, default=256)
    p_frz.add_argument("--first-seed", type=int, default=10000)
    p_frz.add_argument("--splits", type=Path, default=DEFAULT_SPLITS)
    p_frz.add_argument("--binary", type=Path, default=DEFAULT_BINARY)

    p_scr = sub.add_parser("score", help="校验冻结预测完整性并用独立标签文件评分")
    p_scr.add_argument("--forecast", type=Path, required=True)
    p_scr.add_argument("--labels", type=Path, required=True)
    p_scr.add_argument("--splits", type=Path, default=DEFAULT_SPLITS)

    args = parser.parse_args(argv)
    try:
        if args.command == "validate-splits":
            splits_doc = json.loads(args.splits.read_text(encoding="utf-8"))
            obs_doc = json.loads(args.observations.read_text(encoding="utf-8")) if args.observations else None
            out = validate_splits(splits_doc, obs_doc)
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0

        if args.command == "freeze":
            manifest = json.loads(args.inputs.read_text(encoding="utf-8"))
            if args.splits is not None and not args.splits.is_file():
                raise ValueError(f"分组清单不存在: {args.splits}")
            splits_doc = json.loads(args.splits.read_text(encoding="utf-8")) if args.splits else None
            frozen = freeze_manifest(
                manifest,
                split=args.split,
                profile=args.profile,
                default_runs=args.runs,
                default_first_seed=args.first_seed,
                splits_doc=splits_doc,
                binary=args.binary,
            )
            encoded = json.dumps(frozen, ensure_ascii=False, indent=2) + "\n"
            if args.output:
                args.output.parent.mkdir(parents=True, exist_ok=True)
                args.output.write_text(encoded, encoding="utf-8")
            else:
                sys.stdout.write(encoded)
            return 0

        if args.command == "score":
            forecast = json.loads(args.forecast.read_text(encoding="utf-8"))
            labels = json.loads(args.labels.read_text(encoding="utf-8"))
            if args.splits is not None and not args.splits.is_file():
                raise ValueError(f"分组清单不存在: {args.splits}")
            splits_doc = json.loads(args.splits.read_text(encoding="utf-8")) if args.splits else None
            report = score_forecast(forecast, labels, splits_doc=splits_doc)
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return 0
    except ValueError as err:
        print(f"错误: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
