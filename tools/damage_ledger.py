"""Independently audit a jcc-s19-sim/1 replay, not live-game accuracy.

The upstream audit uses rational arithmetic; this verifier works on the
public single-fight export without importing the engine.
"""
from collections import Counter
from fractions import Fraction

SOURCES = ("trait_bonus", "role", "heartsteel", "steadfast", "visage",
           "bramble", "ability", "artifact", "ensemble", "augment")
OPTIONAL_SOURCES = {"artifact", "ensemble", "augment"}
SETTLED = ("hp_lost", "absorbed", "overkill", "deferred", "transferred")


class AuditError(ValueError):
    def __init__(self, reason, key=None):
        super().__init__(reason)
        self.key = key


class Missing(AuditError):
    pass


def field(record, key):
    if not isinstance(record, dict):
        raise AuditError(f"{key}: expected an object")
    if key not in record:
        raise Missing(f"missing {key}", key)
    return record[key]


def integer(record, key, default=None):
    if not isinstance(record, dict):
        raise AuditError(f"{key}: expected an object")
    value = record.get(key, default) if default is not None else field(record, key)
    if type(value) is not int:
        raise AuditError(f"{key}: expected integer", key)
    return value


def require(actual, expected, label):
    if actual != expected:
        raise AuditError(f"{label}: expected {expected}, got {actual}")


def fraction(record, key, scale):
    n = integer(record, key, 0)
    if not 0 <= n < scale:
        raise AuditError(f"{key}: outside [0, {scale})")
    return Fraction(n, scale)


def check_packet(hit):
    trigger = field(hit, "trigger")
    if trigger not in ("attack", "cast", "effect"):
        raise AuditError(f"unknown trigger {trigger}")
    if "critical" in hit and type(hit["critical"]) is not bool:
        raise AuditError("critical: expected boolean")
    school = field(hit, "school")
    if school not in ("physical", "magic", "true"):
        raise AuditError(f"unknown school {school}")
    packet = integer(hit, "packet") + fraction(hit, "packet_fraction_1e4", 10000)
    raw = integer(hit, "before_defense") + fraction(hit, "before_defense_fraction_1e6", 1000000)
    if packet < 0 or raw < 0:
        raise AuditError("negative packet or before_defense")
    resistance = integer(hit, "resistance")
    reduction = integer(hit, "reduction_pct")
    penetration = integer(hit, "penetration_pct")
    flat = integer(hit, "flat_block")
    parts = field(hit, "durability_sources")
    if not isinstance(parts, dict) or set(parts).difference(SOURCES):
        raise AuditError("invalid or unknown durability_sources")
    factors = [integer(parts, key, 0) if key in OPTIONAL_SOURCES else integer(parts, key)
               for key in SOURCES]
    if any(value < 0 for value in factors):
        raise AuditError("negative durability component")
    require(integer(hit, "durability_pct"), sum(factors), "durability components")
    # The trait-only fractional percent is separate from the integer components.
    factors[0] += fraction(hit, "trait_bonus_fraction_1e4", 10000)
    if not (0 <= reduction <= 100 and 0 <= penetration <= 100 and flat >= 0):
        raise AuditError("invalid resistance/block modifier")
    if school == "true":
        require((resistance, reduction, penetration, flat, *factors),
                (0,) * (4 + len(factors)), "true damage defense modifiers")
        require(raw, packet, "true damage raw packet")
        require(packet.denominator, 1, "true damage must be integral")
    effective = max(0, resistance) * Fraction(100 - reduction, 100) * Fraction(100 - penetration, 100)
    recorded_effective = field(hit, "effective_resistance")
    if type(recorded_effective) not in (float, int):
        raise AuditError("effective_resistance: expected number")
    require(recorded_effective, float(effective), "effective resistance")
    mitigated = raw * 100 / (100 + effective)
    expected = max(1, int(mitigated * (1 - Fraction(sum(factors), 100)) - flat))
    alternative = mitigated
    for value in factors:
        alternative *= 1 - Fraction(value, 100)
    alternate_display = max(1, int(alternative - flat))
    require(integer(hit, "alternative_damage"), alternate_display, "multiplicative counterfactual")
    require(integer(hit, "alternative_delta"), alternate_display - expected, "counterfactual delta")
    require(integer(hit, "displayed"), expected, "displayed damage")
    require(integer(hit, "after_defense"), expected, "after_defense")
    paid = [integer(hit, key, 0) if key in ("deferred", "transferred") else integer(hit, key)
            for key in SETTLED]
    if any(value < 0 for value in paid):
        raise AuditError("negative settlement component")
    require(sum(paid), expected, "settlement sum")
    return paid


def audit(report):
    result = {"seed": report.get("seed") if isinstance(report, dict) else None,
              "profile": None, "checked_packets": 0, "checked_actor_frames": 0,
              "coverage": {}, "status": "passed", "first_difference": None,
              "limits": ["source amplification before defense is not independently identifiable",
                         "shield/HP availability, later deferred/transfer delivery and real-game rules "
                         "are not independently established by this export"]}
    coverage = Counter()
    where = {}
    try:
        opening = field(report, "opening")
        require(field(opening, "schema"), "jcc-s19-sim/1", "report schema")
        profile = field(field(opening, "request"), "profile")
        result["profile"] = profile
        if profile not in ("jcc-19.4", "tft-19.1c"):
            raise Missing(f"unsupported profile {profile}")
        seed = integer(report, "seed")
        if not 0 <= seed <= 0xffffffff:
            raise AuditError("invalid seed")
        require(integer(field(opening, "request"), "seed"), seed, "seed")
        replay = field(report, "replay")
        if not isinstance(replay, dict):
            raise Missing("replay frames/hits not exported")
        hits, frames, scores = (field(replay, "hits"), field(replay, "frames"),
                                field(report, "scores"))
        if not all(isinstance(value, list) for value in (hits, frames, scores)):
            raise AuditError("hits, frames and scores must be arrays")
        if not frames or not scores:
            raise Missing("empty frames or scores")
        n = len(scores)
        tick_ms = integer(opening, "tick_ms")
        if tick_ms <= 0:
            raise AuditError("nonpositive tick duration")
        require(integer(report, "duration_ms"), (len(frames) - 1) * tick_ms, "duration")
        by_tick = [[] for _ in frames]
        last_tick = 0
        for index, hit in enumerate(hits):
            where = {"packet": index}
            if isinstance(hit, dict):
                where.update({k: hit.get(k) for k in ("tick", "source", "target")})
            tick, source, target = (integer(hit, k) for k in ("tick", "source", "target"))
            launched = integer(hit, "launched")
            if not (0 <= launched <= tick and last_tick <= tick < len(frames)
                    and 0 <= source < n and 0 <= target < n):
                raise AuditError("invalid contact time/order or actor index")
            if hit.get("redirected_from") is not None:
                original = integer(hit, "redirected_from")
                if not 0 <= original < n or original == target:
                    raise AuditError("redirected_from must identify a different, valid actor")
            last_tick = tick
            paid = check_packet(hit)
            by_tick[tick].append((source, target, paid))
            coverage[field(hit, "school")] += 1
            for key in ("flat_block", "absorbed", "overkill", "deferred", "transferred",
                        "reduction_pct", "penetration_pct", "before_defense_fraction_1e6",
                        "trait_bonus_fraction_1e4", "alternative_delta"):
                if hit.get(key, 0):
                    coverage[key] += 1
            result["checked_packets"] += 1
        # These are cumulative accounting columns, not an attempt to infer HP
        # from damage alone: heals, summons, transforms and HP changes exist.
        totals = [[0, 0, 0, 0, 0] for _ in scores]  # dealt HP, shield, taken HP, absorbed, overkill
        for tick, frame in enumerate(frames):
            where = {"tick": tick}
            require(integer(frame, "tick"), tick, "frame order")
            for src, dst, (hp, shield, over, _, _) in by_tick[tick]:
                totals[src][0] += hp
                totals[src][1] += shield
                totals[src][4] += over
                totals[dst][2] += hp
                totals[dst][3] += shield
            actors = field(frame, "actors")
            if not isinstance(actors, list):
                raise AuditError("actors must be an array")
            require(len(actors), n, "frame actor count")
            for actor, state in enumerate(actors):
                where = {"tick": tick, "actor": actor}
                require(integer(state, "hp_damage"), totals[actor][0], "frame dealt HP")
                require(integer(state, "absorbed"), totals[actor][3], "frame absorbed")
                hp, maximum, shield = (integer(state, k) for k in ("hp", "max_hp", "shield"))
                if not (0 <= hp <= maximum and shield >= 0):
                    raise AuditError("invalid HP/shield bounds")
                result["checked_actor_frames"] += 1
        for actor, score in enumerate(scores):
            where = {"tick": len(frames) - 1, "actor": actor}
            require(integer(score, "actor"), actor, "score actor order")
            hp, shield, taken, absorbed, over = totals[actor]
            for key, value in zip(("hp_damage", "shield_damage", "taken_hp", "absorbed",
                                   "overkill", "damage", "hp"),
                                  (hp, shield, taken, absorbed, over, hp + shield,
                                   integer(frames[-1]["actors"][actor], "hp"))):
                require(integer(score, key), value, f"final score {key}")
        if not hits:
            raise Missing("no damage packets to audit")
    except (AuditError, OverflowError) as error:
        result["status"] = "incomplete" if isinstance(error, Missing) else "failed"
        if isinstance(error, AuditError) and error.key is not None:
            where["field"] = error.key
        result["first_difference"] = {**where, "reason": str(error)}
    result["coverage"] = dict(sorted(coverage.items()))
    return result
