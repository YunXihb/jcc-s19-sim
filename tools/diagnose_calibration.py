#!/usr/bin/env python3
"""Localize a persistent replay-vs-observation gap without tuning the engine."""
import argparse
from collections import Counter, defaultdict
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import statistics
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":")).encode()).hexdigest()


def window(at_ms, step, timing_ms):
    """Include nearest frame plus all ticks in the declared timing envelope."""
    nearest = (at_ms + step // 2) // step
    low = max(0, (at_ms - timing_ms + step - 1) // step)
    high = max(0, (at_ms + timing_ms) // step)
    return min(low, nearest), nearest, max(high, nearest)


def hp_percent(state):
    maximum = state["max_hp"]
    if maximum <= 0:
        raise ValueError("opening actor has no valid max_hp")
    return 100 * max(0, min(maximum, state["hp"])) / maximum


def classify(point, tolerance_pp):
    """Outside the entire tested envelope; do not call early terminal holds
    a mechanism divergence. Thresholds are sensitivity assumptions."""
    if point["ended_in_window"]:
        return "terminal_overlap"
    observed = point["observed_pct"]
    if observed + tolerance_pp < point["envelope_min"]:
        return "engine_hp_high"
    if observed - tolerance_pp > point["envelope_max"]:
        return "engine_hp_low"
    return "within_envelope"


def persistent(points, max_gap_ms):
    """First same-direction adjacent available readings on the same actor;
    enforce the maximum elapsed gap and do not bridge a recorded reset."""
    last = {}
    gaps = []
    for point in sorted(points, key=lambda p: (p["at_ms"], p["actor"])):
        actor = point["actor"]
        previous = last.get(actor)
        direction = point["status"]
        if (direction in ("engine_hp_high", "engine_hp_low") and previous
                and previous["status"] == direction
                and 0 < point["at_ms"] - previous["at_ms"] <= max_gap_ms):
            gaps.append((previous, point))
        last[actor] = point
    return min(gaps, key=lambda p: (p[0]["at_ms"], p[0]["actor"])) if gaps else None


def scenarios(base, matrix):
    yield "as_recorded", deepcopy(base)
    if not matrix:
        return
    # Only the specific recorded H case has these predeclared alternatives.
    if (base.get("profile") != "jcc-19.4" or len(base["board"]) != 2
            or len(base["opponent"]) != 3 or base["board"][0]["hero"] != "凯南"
            or base["opponent"][1]["hero"] != "吉格斯"
            or base["opponent"][1]["at"] != "D6" or base.get("kennen_block")):
        raise ValueError("--kennen-matrix is only defined for the recorded H case")
    for cell in ("D6", "C6"):
        for star, channel in ((False, False), (True, False), (False, True), (True, True)):
            if cell == "D6" and not star and not channel:
                continue
            request = deepcopy(base)
            request["opponent"][1]["at"] = cell
            request["kennen_block"] = {"use_star_tooltip": star,
                                        "share_seraphine_channel": channel}
            yield f"{cell}/star={int(star)}/channel={int(channel)}", request


def replay(binary, request):
    output = subprocess.run([str(binary), "replay", "-"],
                            input=json.dumps(request, ensure_ascii=False), text=True,
                            capture_output=True, check=True)
    return json.loads(output.stdout)


def event_summary(logs, actor, start, end):
    """Aggregate model-side hits in a labelled window over every seed.
    Actual attacks/casts are not present in the saved health observations."""
    groups = defaultdict(Counter)
    cast_packets = Counter()
    for log in logs:
        for hit in log["hits"]:
            if hit["target"] != actor or not start <= hit["tick"] <= end:
                continue
            g = groups[(hit["source"], hit["trigger"], hit["school"])]
            g["packets"] += 1
            if hit["trigger"] == "cast":
                cast_packets[(hit["source"], hit["launched"])] += 1
            for k in ("before_defense", "after_defense", "flat_block", "hp_lost", "absorbed"):
                g[k] += hit[k]
    # All cast launches are included, because an AoE can hit an actor
    # who was not its declared target.
    casts = Counter((c["source"], c.get("target"), c["tick"])
                    for log in logs for c in log["casts"]
                    if start <= c["tick"] <= end)
    n = len(logs)
    return {
        "model_only": True, "from_tick": start, "through_tick": end,
        "auxiliary_slots_may_vary_by_seed": True,
        "cast_hit_launch_ticks": [{"source": s, "launched_tick": t, "mean_packets": v/n}
                                  for (s,t),v in sorted(cast_packets.items())],
        "mean_hits": [{"source": key[0], "trigger": key[1], "school": key[2],
                       **{k: v / n for k, v in sorted(g.items())}}
                      for key, g in sorted(groups.items())],
        "cast_launches": [{"source": s, "target": t, "tick": tick, "mean_count": v/n}
                          for (s,t,tick),v in sorted(casts.items(),
                              key=lambda p:(p[0][2],p[0][0],-1 if p[0][1] is None else p[0][1]))],
    }


def diagnose(binary, request, observations, runs, timing_ms, tolerance_pp, max_gap_ms):
    first_seed = request.get("seed", 0)
    if (type(runs) is not int or type(first_seed) is not int
            or not 1 <= runs <= 4096 or not 0 <= first_seed <= 2**32-runs):
        raise ValueError("invalid fixed seed range (1–4096 runs)")
    count = len(request["board"]) + len(request["opponent"])
    points = []
    seen = set()
    for reading in observations:
        actor, at, obs = reading["actor"], reading["at_ms"], reading["percent"]
        if (type(actor) is not int or not 0 <= actor < count
                or type(at) is not int or at < 0
                or not math.isfinite(obs) or not 0 <= obs <= 100
                or (actor, at) in seen):
            raise ValueError("invalid or duplicate health observation")
        seen.add((actor, at))
        points.append({"actor": actor, "at_ms": at, "observed_pct": obs,
                       "nominal": [], "envelope_min": 100., "envelope_max": 0.,
                       "ended_in_window": 0, "ended_before_nominal": 0})
    if not points:
        raise ValueError("no health observations")
    logs, outcomes = [], Counter()
    step = None
    opening_actors = None
    for i in range(runs):
        trial = deepcopy(request)
        trial["seed"] = first_seed + i
        report = replay(binary, trial)
        if report["seed"] != first_seed + i:
            raise ValueError("replay seed mismatch")
        if report["opening"]["schema"] != "jcc-s19-sim/1":
            raise ValueError("unsupported replay schema")
        opening = report["opening"]
        actors = [{"actor": m["actor"], "name": m["name"], "side": m["side"],
                   "at": m["at"], "star": m["star"]}
                  for m in opening["board"] + opening["opponent"]]
        if [m["actor"] for m in actors] != list(range(count)):
            raise ValueError("inconsistent opening actor indices")
        if step is None:
            step = report["opening"]["tick_ms"]
            if type(step) is not int or step <= 0:
                raise ValueError("invalid replay tick duration")
            opening_actors = actors
        elif step != report["opening"]["tick_ms"] or actors != opening_actors:
            raise ValueError("inconsistent replay tick duration or opening actors")
        frames = report["replay"]["frames"]
        last = len(frames) - 1
        if not frames or report["duration_ms"] != last * step or any(
                frame["tick"] != tick for tick, frame in enumerate(frames)):
            raise ValueError("invalid replay length")
        for point in points:
            low, nearest, high = window(point["at_ms"], step, timing_ms)
            actor = point["actor"]
            nominal = hp_percent(frames[min(nearest, last)]["actors"][actor])
            point["nominal"].append(nominal)
            if last < nearest:
                point["ended_before_nominal"] += 1
            if last <= high:
                point["ended_in_window"] += 1
            values = [hp_percent(frames[t]["actors"][actor])
                      for t in range(min(low, last), min(high, last) + 1)]
            point["envelope_min"] = min(point["envelope_min"], min(values))
            point["envelope_max"] = max(point["envelope_max"], max(values))
        logs.append({k: report["replay"][k] for k in ("hits", "casts")})
        outcomes[report["outcome"]] += 1
    for point in points:
        v = point.pop("nominal")
        point["nominal_mean"] = statistics.mean(v)
        point["nominal_min"] = min(v)
        point["nominal_max"] = max(v)
        point["status"] = classify(point, tolerance_pp)
        point["signed_mean_error_pp"] = point["nominal_mean"] - point["observed_pct"]
    points.sort(key=lambda p: (p["at_ms"], p["actor"]))
    first = persistent(points, max_gap_ms)
    gap = None
    if first:
        a, b = first
        previous = max((p["at_ms"] for p in points if p["actor"] == a["actor"]
                        and p["at_ms"] < a["at_ms"]), default=0)
        start, _, _ = window(previous, step, timing_ms)
        _, _, end = window(b["at_ms"], step, timing_ms)
        gap = {"first": a, "confirmed_at": b, "previous_observation_ms": previous,
               "model_events": event_summary(logs, a["actor"], start, end)}
    return {"request_sha256": digest(request), "first_seed": first_seed,
            "runs": runs, "outcomes": dict(outcomes), "tick_ms": step,
            "opening_actors": opening_actors,
            "first_persistent": gap, "points": points}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", type=Path)
    parser.add_argument("--binary", type=Path, default=ROOT/"target/release/jcc-s19-sim")
    parser.add_argument("--timing-ms", type=int, default=333)
    parser.add_argument("--tolerance-pp", type=float, default=5.)
    parser.add_argument("--max-gap-ms", type=int, default=2000)
    parser.add_argument("--kennen-matrix", action="store_true")
    args = parser.parse_args()
    if (not 0 <= args.timing_ms <= 5000 or not 0 <= args.tolerance_pp <= 100
            or args.max_gap_ms <= 0):
        parser.error("invalid sensitivity assumptions")
    source = args.case.read_bytes()
    case = json.loads(source)
    actual_end = case["actual"].get("duration_ms")
    if actual_end is not None and any(p["at_ms"] > actual_end for p in case["actual"]["health"]):
        parser.error("health observation later than actual battle end")
    binary = args.binary.resolve()
    result = {
        "schema": "jcc-calibration-diagnosis/1",
        "case_sha256": hashlib.sha256(source).hexdigest(),
        "binary_sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
        "timing_ms": args.timing_ms, "tolerance_pp": args.tolerance_pp,
        "max_gap_ms": args.max_gap_ms,
        "limits": ["retrospective health measurements, not independent prediction validation",
                   "timing and percentage tolerances are sensitivity assumptions, not calibrated errors",
                   "tested seed/time extrema are not statistical confidence limits",
                   "only model-side events are recorded; no causal mechanism claim"],
        "scenarios": {},
    }
    for label, request in scenarios(case["request"], args.kennen_matrix):
        result["scenarios"][label] = diagnose(binary, request, case["actual"]["health"],
            case["runs"], args.timing_ms, args.tolerance_pp, args.max_gap_ms)
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
