#!/usr/bin/env python3
"""Independent damage ledger auditor for jcc-s19-sim replays (QA-01).

Recomputes every checkable mitigation, durability, flat-block, counterfactual,
packet-conservation, actor-score, and per-frame cumulative invariant using pure
Python integer arithmetic without reusing the simulator's damage code.
"""
from __future__ import annotations

import argparse
from collections import Counter
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
from typing import Any

if __package__:
    from .damage_ledger import SOURCES as DURABILITY_KEYS, audit, check_packet
else:
    from damage_ledger import SOURCES as DURABILITY_KEYS, audit, check_packet

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BINARY = ROOT / "target" / "release" / "jcc-s19-sim"
DEFAULT_FIXTURE = ROOT / "tests" / "fixtures" / "damage.json"

VALID_SCHOOLS = ("physical", "magic", "true")
VALID_TRIGGERS = ("attack", "cast", "effect")


def trunc_div(numerator: int, denominator: int) -> int:
    """Exact integer division truncating toward zero (matches Rust i64/i128 /)."""
    if denominator == 0:
        raise ZeroDivisionError("denominator must be non-zero")
    quotient = abs(numerator) // abs(denominator)
    return -quotient if (numerator < 0) ^ (denominator < 0) else quotient


def extract_hit_dependencies(hit: dict[str, Any]) -> dict[str, Any]:
    """Extract all defense, block, absorption, overkill, defer and transfer inputs."""
    raw_sources = hit.get("durability_sources")
    if not isinstance(raw_sources, dict):
        raw_sources = {}
    sources = {key: int(raw_sources.get(key, 0)) for key in DURABILITY_KEYS}
    unknown_sources = sorted(set(raw_sources.keys()) - set(DURABILITY_KEYS))
    return {
        "launched": int(hit["launched"]),
        "tick": int(hit["tick"]),
        "source": int(hit["source"]),
        "target": int(hit["target"]),
        "trigger": hit.get("trigger"),
        "school": hit.get("school"),
        "packet": int(hit["packet"]),
        "packet_fraction_1e4": int(hit.get("packet_fraction_1e4", 0)),
        "before_defense": int(hit["before_defense"]),
        "before_defense_fraction_1e6": int(hit.get("before_defense_fraction_1e6", 0)),
        "critical": bool(hit.get("critical", False)),
        "resistance": int(hit["resistance"]),
        "reduction_pct": int(hit["reduction_pct"]),
        "penetration_pct": int(hit["penetration_pct"]),
        "effective_resistance": float(hit["effective_resistance"]),
        "durability_pct": int(hit["durability_pct"]),
        "trait_bonus_fraction_1e4": int(hit.get("trait_bonus_fraction_1e4", 0)),
        "durability_sources": sources,
        "unknown_durability_sources": unknown_sources,
        "flat_block": int(hit["flat_block"]),
        "displayed": int(hit["displayed"]),
        "after_defense": int(hit["after_defense"]),
        "alternative_damage": int(hit["alternative_damage"]),
        "alternative_delta": int(hit["alternative_delta"]),
        "absorbed": int(hit["absorbed"]),
        "hp_lost": int(hit["hp_lost"]),
        "overkill": int(hit["overkill"]),
        "deferred": int(hit.get("deferred", 0)),
        "transferred": int(hit.get("transferred", 0)),
        "redirected_from": hit.get("redirected_from"),
    }


def compute_independent_mitigation(dep: dict[str, Any]) -> dict[str, Any]:
    """Independently compute effective resistance, mitigated damage and counterfactual."""
    school = dep["school"]
    before_defense = dep["before_defense"]
    before_frac = dep["before_defense_fraction_1e6"]
    durability_sum = sum(dep["durability_sources"].values())
    trait_frac = dep["trait_bonus_fraction_1e4"]
    flat_block = dep["flat_block"]

    if school == "true":
        effective_scaled = 0
        expected_effective = 0.0
        expected_displayed = max(1, before_defense)
        expected_after_defense = expected_displayed
    else:
        resistance = dep["resistance"]
        reduction = dep["reduction_pct"]
        penetration = dep["penetration_pct"]
        effective_scaled = max(0, resistance) * (100 - reduction) * (100 - penetration)
        expected_effective = effective_scaled / 10_000.0
        denominator = 1_000_000 + effective_scaled
        factor = (100 - dep["durability_pct"]) * 10_000 - trait_frac
        numerator = (
            before_defense * factor
            + trunc_div(before_frac * factor, 1_000_000)
            - flat_block * denominator
        )
        expected_displayed = max(1, trunc_div(numerator, denominator))
        expected_after_defense = expected_displayed

    # Multiplicative durability counterfactual using exact integer rationals.
    top = before_defense * 1_000_000 + before_frac
    bottom = 1_000_000 + effective_scaled
    for idx, key in enumerate(DURABILITY_KEYS):
        pct = dep["durability_sources"][key]
        frac = trait_frac if idx == 0 else 0
        if frac != 0:
            top *= (100 - pct) * 10_000 - frac
            bottom *= 1_000_000
        elif pct != 0:
            top *= 100 - pct
            bottom *= 100
    expected_alternative = max(1, trunc_div(top, bottom) - flat_block)
    expected_alternative_delta = expected_alternative - expected_displayed

    return {
        "durability_sum": durability_sum,
        "effective_scaled": effective_scaled,
        "effective_resistance": expected_effective,
        "displayed": expected_displayed,
        "after_defense": expected_after_defense,
        "alternative_damage": expected_alternative,
        "alternative_delta": expected_alternative_delta,
    }


def _divergence(
    *,
    seed: int | None,
    profile: str | None,
    tick: int | None,
    hit_index: int | None,
    source: int | None,
    target: int | None,
    check: str,
    field: str,
    expected: Any,
    actual: Any,
    detail: str,
) -> dict[str, Any]:
    return {
        "seed": seed,
        "profile": profile,
        "tick": tick,
        "hit_index": hit_index,
        "source": source,
        "target": target,
        "check": check,
        "field": field,
        "expected": expected,
        "actual": actual,
        "detail": detail,
    }


def audit_report(report: dict[str, Any], *, max_divergences: int = 50) -> dict[str, Any]:
    """Audit one replay report JSON and return structured verification output."""
    if type(max_divergences) is not int or max_divergences < 0:
        raise ValueError("max_divergences 必须为非负整数")
    # Check the unmodified export before the diagnostic path converts numbers.
    # Missing or malformed data can never be rescued by a lossy int() conversion.
    proof = audit(report)
    first = proof["first_difference"]
    if first is None:
        return _diagnostics(report, max_divergences)

    # Keep the detailed Chinese explanations for arithmetic failures. A malformed
    # record later in the file must not obscure the first broken packet.
    if proof["status"] == "failed" and "tick" in first:
        try:
            detail = _diagnostics(report, max_divergences)
        except (KeyError, ValueError, TypeError, IndexError, AttributeError, ArithmeticError):
            detail = None
        if detail and not detail["ok"]:
            first_hit = detail["first_divergence"]["hit_index"]
            same_field = "field" not in first or first["field"] == detail["first_divergence"]["field"]
            if same_field and first_hit == first.get("packet"):
                return detail

    record = report if isinstance(report, dict) else {}
    replay = record.get("replay")
    hits = replay.get("hits") if isinstance(replay, dict) else None
    scores = record.get("scores")
    issue = _divergence(
        seed=proof["seed"], profile=proof["profile"], tick=first.get("tick"),
        hit_index=first.get("packet"), source=first.get("source"),
        target=first.get("target", first.get("actor")), check=proof["status"],
        field=first.get("field", "replay"), expected="完整且自洽的逐帧战报", actual=None, detail=first["reason"],
    )
    return {
        "ok": False, "status": proof["status"], "seed": proof["seed"], "profile": proof["profile"],
        "outcome": record.get("outcome"), "duration_ms": record.get("duration_ms"),
        "hits_total": len(hits) if isinstance(hits, list) else 0,
        "verified_hits": proof["checked_packets"], "verifiable_checks": 0,
        "frames_checked": 0, "actors": len(scores) if isinstance(scores, list) else 0,
        "feature_coverage": {}, "unverifiable_count": 0, "unverifiable": [],
        "divergence_count": 1, "first_divergence": issue,
        "divergences": [issue] if max_divergences else [],
    }


def _diagnostics(report: dict[str, Any], max_divergences: int) -> dict[str, Any]:
    replay = report.get("replay")
    if not isinstance(replay, dict):
        raise ValueError("报告缺少 replay 字段，请使用 jcc-s19-sim replay 导出含逐笔命中的报告")
    hits = replay.get("hits")
    scores = report.get("scores")
    if not isinstance(hits, list) or not isinstance(scores, list):
        raise ValueError("报告缺少 replay.hits 或 scores 列表")

    frames = replay.get("frames")
    opening = report.get("opening") or {}
    request = opening.get("request") or {}
    seed = report.get("seed", request.get("seed"))
    profile = request.get("profile")
    num_actors = len(scores)
    tick_ms = opening.get("tick_ms")

    if isinstance(frames, list) and frames:
        last_tick = int(frames[-1]["tick"])
    elif hits:
        last_tick = max(int(h["tick"]) for h in hits)
    else:
        last_tick = 0

    divergences: list[dict[str, Any]] = []
    verifiable_checks = 0
    verified_hits = 0

    divergence_count = 0
    first_divergence = None

    def record(div: dict[str, Any]) -> None:
        nonlocal divergence_count, first_divergence
        divergence_count += 1
        if first_divergence is None:
            first_divergence = div
        if len(divergences) < max_divergences:
            divergences.append(div)

    feature_counts: Counter[str] = Counter()
    tick_hit_counts: Counter[int] = Counter()

    # Track sums for actor-level and per-tick reconciliation.
    dealt_hp = [0] * num_actors
    dealt_shield = [0] * num_actors
    dealt_overkill = [0] * num_actors
    taken_hp = [0] * num_actors
    taken_shield = [0] * num_actors
    tick_dealt_hp: dict[int, list[int]] = {}
    tick_taken_shield: dict[int, list[int]] = {}

    # Index true-damage packets for optional transferred follow-up verification.
    true_packets_by_key: Counter[tuple[int, int, int, int]] = Counter()
    for raw_hit in hits:
        if raw_hit.get("school") == "true":
            key = (
                int(raw_hit["tick"]),
                int(raw_hit["launched"]),
                int(raw_hit["source"]),
                int(raw_hit["packet"]),
            )
            true_packets_by_key[key] += 1

    # Unverifiable counters.
    non_true_hits = 0
    amp_modified_hits = 0
    durability_or_block_hits = 0
    deferred_hits = 0
    transferred_hits = 0
    transferred_matched = 0
    transferred_unmatched = 0

    previous_tick = 0
    for idx, raw_hit in enumerate(hits):
        dep = extract_hit_dependencies(raw_hit)
        hit_failed_before = divergence_count
        tick = dep["tick"]
        launched = dep["launched"]
        src = dep["source"]
        dst = dep["target"]
        school = dep["school"]
        trigger = dep["trigger"]
        tick_hit_counts[tick] += 1

        # Feature coverage tracking.
        feature_counts[f"school_{school}"] += 1
        if dep["reduction_pct"] != 0:
            feature_counts["reduction_nonzero"] += 1
        if dep["penetration_pct"] != 0:
            feature_counts["penetration_nonzero"] += 1
        if dep["durability_pct"] != 0:
            feature_counts["durability_nonzero"] += 1
        if dep["trait_bonus_fraction_1e4"] != 0:
            feature_counts["trait_fraction_nonzero"] += 1
        if dep["alternative_delta"] != 0:
            feature_counts["alternative_delta_nonzero"] += 1
        if dep["flat_block"] != 0:
            feature_counts["flat_block_nonzero"] += 1
        if dep["absorbed"] != 0:
            feature_counts["absorbed_nonzero"] += 1
        if dep["overkill"] != 0:
            feature_counts["overkill_nonzero"] += 1
        if dep["deferred"] != 0:
            feature_counts["deferred_nonzero"] += 1
            deferred_hits += 1
        if dep["transferred"] != 0:
            feature_counts["transferred_nonzero"] += 1
            transferred_hits += 1
        if dep["redirected_from"] is not None:
            feature_counts["redirected_nonzero"] += 1
        if school == "true" and trigger == "effect" and launched == tick and dep["hp_lost"] == dep["packet"]:
            feature_counts["direct_or_bleed_true_effect"] += 1

        # Check 1: enums, actor bounds, timestamps, non-negativity.
        verifiable_checks += 1
        if school not in VALID_SCHOOLS:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="schema", field="school", expected=list(VALID_SCHOOLS), actual=school,
                detail="未知的伤害类型",
            ))
            continue
        if trigger not in VALID_TRIGGERS:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="schema", field="trigger", expected=list(VALID_TRIGGERS), actual=trigger,
                detail="未知的触发类型",
            ))
        if not (0 <= src < num_actors):
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="bounds", field="source", expected=f"0..{num_actors - 1}", actual=src,
                detail="伤害来源索引越界",
            ))
        if not (0 <= dst < num_actors):
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="bounds", field="target", expected=f"0..{num_actors - 1}", actual=dst,
                detail="伤害目标索引越界",
            ))
        if dep["redirected_from"] is not None:
            orig = dep["redirected_from"]
            if isinstance(orig, bool) or not isinstance(orig, int) or not (0 <= orig < num_actors) or orig == dst:
                record(_divergence(
                    seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                    check="redirect", field="redirected_from",
                    expected=f"0..{num_actors - 1} 且不等于 target({dst})", actual=orig,
                    detail="转移原目标索引非法或与现目标相同",
                ))
        if tick < previous_tick:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="timing", field="tick", expected=f">= {previous_tick}", actual=tick,
                detail="命中记录未按时间顺序排列",
            ))
        previous_tick = tick
        if not (0 <= launched <= tick <= last_tick):
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="timing", field="launched/tick",
                expected=f"0 <= launched <= tick <= {last_tick}",
                actual={"launched": launched, "tick": tick},
                detail="发射帧或命中帧越界",
            ))
        for field_name in ("packet", "before_defense", "absorbed", "hp_lost", "overkill", "deferred", "transferred", "flat_block"):
            if dep[field_name] < 0:
                record(_divergence(
                    seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                    check="non_negative", field=field_name, expected=">= 0", actual=dep[field_name],
                    detail=f"{field_name} 不允许为负",
                ))
        for pct_field in ("reduction_pct", "penetration_pct"):
            if not (0 <= dep[pct_field] <= 100):
                record(_divergence(
                    seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                    check="range", field=pct_field, expected="0..=100", actual=dep[pct_field],
                    detail=f"{pct_field} 超出合法百分比范围",
                ))
        if not (0 <= dep["before_defense_fraction_1e6"] < 1_000_000):
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="range", field="before_defense_fraction_1e6",
                expected="0..1000000", actual=dep["before_defense_fraction_1e6"],
                detail="before_defense_fraction_1e6 超出小数尾数范围",
            ))
        if not (0 <= dep["trait_bonus_fraction_1e4"] < 10_000):
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="range", field="trait_bonus_fraction_1e4",
                expected="0..10000", actual=dep["trait_bonus_fraction_1e4"],
                detail="trait_bonus_fraction_1e4 超出小数尾数范围",
            ))
        for dkey, dval in dep["durability_sources"].items():
            if dval < 0:
                record(_divergence(
                    seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                    check="non_negative", field=f"durability_sources.{dkey}",
                    expected=">= 0", actual=dval,
                    detail=f"durability_sources.{dkey} 不允许为负",
                ))
        if dep["unknown_durability_sources"]:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="durability_sources", field="durability_sources",
                expected=list(DURABILITY_KEYS), actual=dep["unknown_durability_sources"],
                detail="存在未声明的承伤减免来源键",
            ))

        # Check 2: true-damage bypass invariants.
        if school == "true":
            verifiable_checks += 1
            true_checks = (
                ("resistance", 0, dep["resistance"]),
                ("reduction_pct", 0, dep["reduction_pct"]),
                ("penetration_pct", 0, dep["penetration_pct"]),
                ("durability_pct", 0, dep["durability_pct"]),
                ("trait_bonus_fraction_1e4", 0, dep["trait_bonus_fraction_1e4"]),
                ("flat_block", 0, dep["flat_block"]),
                ("before_defense_fraction_1e6", 0, dep["before_defense_fraction_1e6"]),
                ("before_defense", dep["packet"], dep["before_defense"]),
            )
            for fname, exp, act in true_checks:
                if act != exp:
                    record(_divergence(
                        seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                        check="true_bypass", field=fname, expected=exp, actual=act,
                        detail="真实伤害应绕过抗性、减免、格挡与增幅重算",
                    ))
            for dkey, dval in dep["durability_sources"].items():
                if dval != 0:
                    record(_divergence(
                        seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                        check="true_bypass", field=f"durability_sources.{dkey}", expected=0, actual=dval,
                        detail="真实伤害不应携带任何承伤减免分项",
                    ))
        else:
            non_true_hits += 1
            if dep["before_defense"] != dep["packet"] or dep["before_defense_fraction_1e6"] != dep["packet_fraction_1e4"] * 100:
                amp_modified_hits += 1
            if dep["durability_pct"] != 0 or dep["flat_block"] != 0:
                durability_or_block_hits += 1

        # Independent mitigation recomputation.
        expected = compute_independent_mitigation(dep)

        # Check 3: durability_sources sum == durability_pct.
        verifiable_checks += 1
        if dep["durability_pct"] != expected["durability_sum"]:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="durability_sum", field="durability_pct",
                expected=expected["durability_sum"], actual=dep["durability_pct"],
                detail="durability_pct 与各 durability_sources 分项之和不一致",
            ))

        # Check 4: effective_resistance.
        verifiable_checks += 1
        if not math.isclose(dep["effective_resistance"], expected["effective_resistance"], rel_tol=0.0, abs_tol=1e-9):
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="effective_resistance", field="effective_resistance",
                expected=expected["effective_resistance"], actual=dep["effective_resistance"],
                detail="有效抗性与 resistance * (1 - reduction) * (1 - penetration) 不一致",
            ))

        # Check 5: displayed & after_defense.
        verifiable_checks += 1
        if dep["displayed"] != expected["displayed"]:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="mitigated_displayed", field="displayed",
                expected=expected["displayed"], actual=dep["displayed"],
                detail="独立核算的抗性/减免/固定格挡结果与 displayed 不一致",
            ))
        verifiable_checks += 1
        if dep["after_defense"] != expected["after_defense"]:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="mitigated_after_defense", field="after_defense",
                expected=expected["after_defense"], actual=dep["after_defense"],
                detail="独立核算的减伤后伤害与 after_defense 不一致",
            ))

        # Check 6: multiplicative durability counterfactual.
        verifiable_checks += 1
        if dep["alternative_damage"] != expected["alternative_damage"]:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="alternative_damage", field="alternative_damage",
                expected=expected["alternative_damage"], actual=dep["alternative_damage"],
                detail="乘算减免对照值 alternative_damage 与独立核算不一致",
            ))
        verifiable_checks += 1
        if dep["alternative_delta"] != expected["alternative_delta"]:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="alternative_delta", field="alternative_delta",
                expected=expected["alternative_delta"], actual=dep["alternative_delta"],
                detail="alternative_delta 与 alternative_damage - displayed 不一致",
            ))

        # Check 7: packet conservation (after_defense == absorbed + hp_lost + overkill + deferred + transferred).
        verifiable_checks += 1
        split_sum = dep["absorbed"] + dep["hp_lost"] + dep["overkill"] + dep["deferred"] + dep["transferred"]
        if dep["after_defense"] != split_sum:
            record(_divergence(
                seed=seed, profile=profile, tick=tick, hit_index=idx, source=src, target=dst,
                check="packet_conservation", field="after_defense",
                expected=dep["after_defense"], actual=split_sum,
                detail="抗性后伤害与 absorbed + hp_lost + overkill + deferred + transferred 不平账",
            ))

        # Check 8: transferred packet follow-up tracking.
        if dep["transferred"] > 0:
            followup_key = (tick + 1, tick, src, dep["transferred"])
            if true_packets_by_key[followup_key] > 0:
                true_packets_by_key[followup_key] -= 1
                transferred_matched += 1
            else:
                transferred_unmatched += 1

        # Accumulate per-actor and per-tick totals when indices are in bounds.
        if 0 <= src < num_actors:
            dealt_hp[src] += dep["hp_lost"]
            dealt_shield[src] += dep["absorbed"]
            dealt_overkill[src] += dep["overkill"]
            tick_dealt_hp.setdefault(tick, [0] * num_actors)[src] += dep["hp_lost"]
        if 0 <= dst < num_actors:
            taken_hp[dst] += dep["hp_lost"]
            taken_shield[dst] += dep["absorbed"]
            tick_taken_shield.setdefault(tick, [0] * num_actors)[dst] += dep["absorbed"]

        if divergence_count == hit_failed_before:
            verified_hits += 1

    # Check 9: actor-level score reconciliation.
    seen_score_actors: set[int] = set()
    for score in scores:
        actor = int(score["actor"])
        if not (0 <= actor < num_actors):
            record(_divergence(
                seed=seed, profile=profile, tick=last_tick, hit_index=None,
                source=actor, target=actor, check="scores", field="actor",
                expected=f"0..{num_actors - 1}", actual=actor,
                detail="终局成绩表中的 actor 索引越界",
            ))
            continue
        if actor in seen_score_actors:
            record(_divergence(
                seed=seed, profile=profile, tick=last_tick, hit_index=None,
                source=actor, target=actor, check="scores", field="actor",
                expected="unique actor index", actual=actor,
                detail=f"终局成绩表中棋子 {actor} 重复出现",
            ))
            continue
        seen_score_actors.add(actor)
        actor_checks = (
            ("hp_damage", dealt_hp[actor], int(score["hp_damage"]), actor, None),
            ("shield_damage", dealt_shield[actor], int(score["shield_damage"]), actor, None),
            ("damage", dealt_hp[actor] + dealt_shield[actor], int(score["damage"]), actor, None),
            ("overkill", dealt_overkill[actor], int(score["overkill"]), actor, None),
            ("taken_hp", taken_hp[actor], int(score["taken_hp"]), None, actor),
            ("absorbed", taken_shield[actor], int(score["absorbed"]), None, actor),
        )
        for fname, exp, act, src_a, dst_a in actor_checks:
            verifiable_checks += 1
            if act != exp:
                record(_divergence(
                    seed=seed, profile=profile, tick=last_tick, hit_index=None,
                    source=src_a, target=dst_a, check="actor_scores", field=fname,
                    expected=exp, actual=act,
                    detail=f"棋子 {actor} 的终局 {fname} 与逐笔命中合计不一致",
                ))

    for missing_actor in range(num_actors):
        if missing_actor not in seen_score_actors:
            record(_divergence(
                seed=seed, profile=profile, tick=last_tick, hit_index=None,
                source=missing_actor, target=missing_actor, check="scores", field="actor",
                expected=missing_actor, actual=None,
                detail=f"终局成绩表缺少棋子 {missing_actor}",
            ))

    # Global score conservation.
    verifiable_checks += 2
    total_dealt_hp = sum(int(s["hp_damage"]) for s in scores)
    total_taken_hp = sum(int(s["taken_hp"]) for s in scores)
    if total_dealt_hp != total_taken_hp:
        record(_divergence(
            seed=seed, profile=profile, tick=last_tick, hit_index=None,
            source=None, target=None, check="global_conservation", field="hp_damage_vs_taken_hp",
            expected=total_dealt_hp, actual=total_taken_hp,
            detail="全场造成生命伤害合计与承受生命伤害合计不一致",
        ))
    total_dealt_shield = sum(int(s["shield_damage"]) for s in scores)
    total_taken_shield = sum(int(s["absorbed"]) for s in scores)
    if total_dealt_shield != total_taken_shield:
        record(_divergence(
            seed=seed, profile=profile, tick=last_tick, hit_index=None,
            source=None, target=None, check="global_conservation", field="shield_damage_vs_absorbed",
            expected=total_dealt_shield, actual=total_taken_shield,
            detail="全场造成护盾伤害合计与吸收护盾合计不一致",
        ))

    # Check 10: per-frame cumulative reconciliation when frames are present.
    frames_checked = 0
    if isinstance(frames, list) and frames:
        if tick_ms is not None and "duration_ms" in report:
            verifiable_checks += 1
            expected_duration = (len(frames) - 1) * int(tick_ms)
            if int(report["duration_ms"]) != expected_duration:
                record(_divergence(
                    seed=seed, profile=profile, tick=last_tick, hit_index=None,
                    source=None, target=None, check="frames_duration", field="duration_ms",
                    expected=expected_duration, actual=report["duration_ms"],
                    detail="duration_ms 与 (帧数 - 1) * tick_ms 不一致",
                ))
        cum_dealt_hp = [0] * num_actors
        cum_taken_shield = [0] * num_actors
        for expected_tick, frame in enumerate(frames):
            frames_checked += 1
            frame_tick = int(frame["tick"])
            verifiable_checks += 1
            if frame_tick != expected_tick:
                record(_divergence(
                    seed=seed, profile=profile, tick=frame_tick, hit_index=None,
                    source=None, target=None, check="frame_sequence", field="tick",
                    expected=expected_tick, actual=frame_tick,
                    detail="回放帧序号不连续",
                ))
            row_dealt = tick_dealt_hp.get(frame_tick)
            row_abs = tick_taken_shield.get(frame_tick)
            if row_dealt:
                for a in range(num_actors):
                    cum_dealt_hp[a] += row_dealt[a]
            if row_abs:
                for a in range(num_actors):
                    cum_taken_shield[a] += row_abs[a]
            actors = frame.get("actors") or []
            if len(actors) != num_actors:
                record(_divergence(
                    seed=seed, profile=profile, tick=frame_tick, hit_index=None,
                    source=None, target=None, check="frame_actors", field="actors.len",
                    expected=num_actors, actual=len(actors),
                    detail="回放帧中的棋子数量与 scores 不一致",
                ))
                continue
            for a, st in enumerate(actors):
                verifiable_checks += 2
                if int(st["hp_damage"]) != cum_dealt_hp[a]:
                    record(_divergence(
                        seed=seed, profile=profile, tick=frame_tick, hit_index=None,
                        source=a, target=None, check="frame_cumulative", field="hp_damage",
                        expected=cum_dealt_hp[a], actual=st["hp_damage"],
                        detail=f"第 {frame_tick} 帧棋子 {a} 累计生命伤害与逐笔命中不一致",
                    ))
                if int(st["absorbed"]) != cum_taken_shield[a]:
                    record(_divergence(
                        seed=seed, profile=profile, tick=frame_tick, hit_index=None,
                        source=None, target=a, check="frame_cumulative", field="absorbed",
                        expected=cum_taken_shield[a], actual=st["absorbed"],
                        detail=f"第 {frame_tick} 帧棋子 {a} 累计护盾吸收与逐笔命中不一致",
                    ))
        # Final frame HP == score HP.
        final_actors = frames[-1].get("actors") or []
        if len(final_actors) == num_actors:
            for score in scores:
                a = int(score["actor"])
                if not (0 <= a < num_actors):
                    continue
                verifiable_checks += 1
                if int(final_actors[a]["hp"]) != int(score["hp"]):
                    record(_divergence(
                        seed=seed, profile=profile, tick=last_tick, hit_index=None,
                        source=None, target=a, check="final_hp", field="hp",
                        expected=score["hp"], actual=final_actors[a]["hp"],
                        detail=f"终局帧棋子 {a} 生命值与 scores.hp 不一致",
                    ))

    # Summarize what CANNOT be independently verified from DamageRecord + Replay alone.
    multi_hit_tick_hits = sum(cnt for cnt in tick_hit_counts.values() if cnt > 1)
    unverifiable: list[dict[str, Any]] = []
    if non_true_hits > 0:
        unverifiable.append({
            "code": "amp_and_skill_raw",
            "affected_hits": non_true_hits,
            "amp_changed_hits": amp_modified_hits,
            "missing_fields": [
                "attacker_live_amp", "attacker_live_ad_ap", "overtime_step",
                "weaken_or_captivated_state", "mark_bonus",
            ],
            "reason": (
                "导出命中记录只包含 packet 与 before_defense，未导出命中瞬间的攻击者实时增伤、"
                "加时倍率、虚弱/魅惑与印记倍率，无法独立反算 packet -> before_defense。"
            ),
        })
        unverifiable.append({
            "code": "pre_hit_defense_state",
            "affected_hits": non_true_hits,
            "missing_fields": [
                "target_live_armor_mr", "stoneplate_focus_count",
                "sunder_shred_timers", "equipment_aura_flags",
            ],
            "reason": (
                "导出帧只记录帧末血蓝盾，未导出命中瞬间目标的实时双抗、石像鬼聚火人数、"
                "破甲/碎抗剩余帧与光环状态，因此 resistance/reduction_pct/penetration_pct 仅按给定输入复核。"
            ),
        })
    if durability_or_block_hits > 0:
        unverifiable.append({
            "code": "durability_and_flat_block_origin",
            "affected_hits": durability_or_block_hits,
            "missing_fields": [
                "mid_tick_hp_before_hit", "guarded_or_concealed_timers",
                "kennen_channel_dedup_state",
            ],
            "reason": (
                "同帧内逐笔命中前的瞬时血量比例与减伤/格挡触发器未单独导出，"
                "只能核对 durability_sources 合计及减伤公式，无法独立反推各分项来源。"
            ),
        })
    if multi_hit_tick_hits > 0 or deferred_hits > 0 or transferred_unmatched > 0:
        unverifiable.append({
            "code": "mid_tick_shield_hp_and_deferred_schedule",
            "affected_hits": multi_hit_tick_hits,
            "deferred_hits": deferred_hits,
            "transferred_hits": transferred_hits,
            "transferred_followup_matched": transferred_matched,
            "transferred_followup_unmatched": transferred_unmatched,
            "missing_fields": [
                "mid_tick_shield_and_hp_before_each_hit",
                "deferred_bleed_schedule",
                "transfer_receiver_untargetable_state",
            ],
            "reason": (
                "回放帧仅保留帧末血量与护盾，不含同帧多笔命中与治疗之间的瞬时盾血顺序，"
                "也不含死亡之蔑延付流血拆分表与转移接收者不可选中状态；因此只复核单笔守恒与终局/帧末汇总。"
            ),
        })

    return {
        "ok": divergence_count == 0,
        "status": "failed" if divergence_count else "passed",
        "seed": seed,
        "profile": profile,
        "outcome": report.get("outcome"),
        "duration_ms": report.get("duration_ms"),
        "hits_total": len(hits),
        "verified_hits": verified_hits,
        "verifiable_checks": verifiable_checks,
        "frames_checked": frames_checked,
        "actors": num_actors,
        "feature_coverage": dict(sorted(feature_counts.items())),
        "unverifiable_count": len(unverifiable),
        "unverifiable": unverifiable,
        "divergence_count": divergence_count,
        "first_divergence": first_divergence,
        "divergences": divergences,
    }


def run_replay(
    request_source: Path | dict[str, Any],
    *,
    profile: str | None = None,
    seed: int | None = None,
    binary: Path = DEFAULT_BINARY,
) -> dict[str, Any]:
    """Invoke `jcc-s19-sim replay` on a request file or dict and parse JSON output."""
    if not binary.is_file():
        raise FileNotFoundError(f"未找到可执行文件 {binary}，请先执行 cargo build --locked --release")
    temp_path: Path | None = None
    try:
        if isinstance(request_source, dict):
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tmp:
                json.dump(request_source, tmp, ensure_ascii=False)
                temp_path = Path(tmp.name)
            input_arg = str(temp_path)
        else:
            input_arg = str(request_source)
        cmd = [str(binary), "replay", input_arg]
        if profile is not None:
            cmd.extend(["--profile", profile])
        if seed is not None:
            cmd.extend(["--seed", str(seed)])
        proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"执行 {' '.join(cmd)} 失败: {proc.stderr.strip() or proc.stdout.strip()}")
        return json.loads(proc.stdout)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


def audit_suite(
    *,
    fixture_path: Path = DEFAULT_FIXTURE,
    binary: Path = DEFAULT_BINARY,
    profiles: tuple[str, ...] = ("jcc-19.4", "tft-19.1c"),
) -> dict[str, Any]:
    """Audit the minimal fixture snapshot plus full-board replays on both rulesets."""
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    results: list[dict[str, Any]] = []

    # 1. Hand-crafted minimal snapshot covering all damage mechanisms.
    snap_res = audit_report(fixture["replay_snapshot"])
    snap_res["case"] = "fixture_snapshot"
    results.append(snap_res)

    # 2. Live replays across both rulesets.
    for scenario in fixture["scenarios"]:
        name = scenario["id"]
        seeds = scenario.get("seeds", [0])
        if "request_file" in scenario:
            req_path = ROOT / scenario["request_file"]
            raw = json.loads(req_path.read_text(encoding="utf-8"))
            req_obj = raw["request"] if scenario.get("extract_request_key") else raw
        else:
            req_obj = scenario["request"]
        for prof in profiles:
            for seed in seeds:
                rep = run_replay(req_obj, profile=prof, seed=seed, binary=binary)
                res = audit_report(rep)
                res["case"] = f"{name}:{prof}:seed={seed}"
                results.append(res)

    all_ok = all(r["ok"] for r in results)
    first_div = next((r["first_divergence"] for r in results if r["first_divergence"] is not None), None)
    return {
        "ok": all_ok,
        "cases": len(results),
        "total_hits": sum(r["hits_total"] for r in results),
        "total_verifiable_checks": sum(r["verifiable_checks"] for r in results),
        "first_divergence": first_div,
        "results": results,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="独立核算 jcc-s19-sim 伤害账本并定位首个分歧")
    parser.add_argument("reports", nargs="*", help="按文件逐行核账，- 表示标准输入")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--replay", help="已导出的 replay JSON 文件路径，'-' 表示标准输入")
    group.add_argument("--request", help="输入请求 JSON 文件路径，调用 jcc-s19-sim replay 后复核")
    group.add_argument("--suite", action="store_true", help="运行双规则全场复核套件（含夹具与示例）")
    parser.add_argument("--profile", choices=("jcc-19.4", "tft-19.1c"), help="配合 --request 使用的规则集")
    parser.add_argument("--seed", type=int, help="配合 --request 使用的随机种子")
    parser.add_argument("--binary", type=Path, default=DEFAULT_BINARY, help="jcc-s19-sim 可执行文件路径")
    parser.add_argument("--fixture", type=Path, default=DEFAULT_FIXTURE, help="夹具文件路径")
    args = parser.parse_args(argv)

    if bool(args.reports) == bool(args.replay or args.request or args.suite):
        parser.error("请选择文件列表、--replay、--request 或 --suite 中的一种")
    if args.reports:
        code = 0
        for path in args.reports:
            try:
                data = json.load(sys.stdin) if path == "-" else json.loads(Path(path).read_bytes())
                result = audit(data)
            except (OSError, ValueError) as error:
                result = {"status": "failed", "first_difference": {"reason": str(error)}}
            print(json.dumps({"path": path, **result}, ensure_ascii=False))
            code = max(code, {"passed": 0, "failed": 1, "incomplete": 2}[result["status"]])
        return code

    if args.replay:
        text = sys.stdin.read() if args.replay == "-" else Path(args.replay).read_text(encoding="utf-8")
        result = audit_report(json.loads(text))
    elif args.request:
        raw = json.loads(Path(args.request).read_text(encoding="utf-8"))
        req = raw["request"] if isinstance(raw, dict) and "request" in raw and "board" not in raw else raw
        report = run_replay(req, profile=args.profile, seed=args.seed, binary=args.binary)
        result = audit_report(report)
    else:
        result = audit_suite(fixture_path=args.fixture, binary=args.binary)

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] else (2 if result.get("status") == "incomplete" else 1)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        print(json.dumps({"ok": False, "status": "failed", "error": str(error)}, ensure_ascii=False))
        raise SystemExit(1)
