#!/usr/bin/env python3
"""Regenerate the pinned numerical snapshot. No client or artwork is needed."""
import argparse
from decimal import Decimal
import json
from pathlib import Path
import re
import urllib.request
if __package__:
    from .coefficients import coefficients, ranked
else:
    from coefficients import coefficients, ranked

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT / "crates/s19-core"
SOURCE = "https://game.gtimg.cn/images/lol/act/jkzlk/js/19/19.19.4-S20/"
# Index is the stable engine key in upstream c2856c4. Values are JCC form IDs.
HERO_IDS = [
    1550, 1551, 1552, 1553, 1554, 1555, 1556, 1557, 1558, 1559, 1560, 1561, 1562, 1563, 1564,
    2550, 2551, 2552, 2553, 2554, 2555, 2556, 2557, 2558, 2559, 2560, 2561, 2562, 2563, 2564,
    2565, 2567, 2566, 3551, 3554, 3552, 3553, 4553, 3555, 3556, 3557, 3558, 3559, 3560, 3561,
    3563, 3564, 3565, 3566, 4550, 4551, 3550, 4552, 4554, 4555, 4556, 4557, 4558, 4559, 4560,
    4561, 4562, 4563, 4564, 4565, 4566, 4567, 4568, 4569, 3567, 4570, 5550, 5551, 5552, 5553,
    5554, 7551, 5555, 5556, 5557, 5558, 5559, 5560, 5561, 5563, 7554, 5564, 5565, 5566, 5567,
    7550, 7560, 7552, 7553,
]
# Engine bit -> JCC trait ID. Validate by exact set membership, not numeric order.
GROUPS = [513, 364, 509, 365, 501, 362, 504, 512, 353, 505, 507, 356, 366, 511,
          357, 508, 363, 352, 500, 502, 506, 358, 354, 361, 359, 510, 503]
ITEMS = {
    1001: "sword", 1002: "bow", 1003: "rod", 1004: "tear", 1005: "vest",
    1006: "cloak", 1007: "belt", 1009: "gloves",
    2001: "infinity", 2003: "gunblade", 2004: "shojin", 2005: "edge_of_night",
    2006: "bloodthirster", 2007: "sterak", 2009: "red_buff", 2010: "rageblade",
    2011: "void_staff", 2012: "titan", 2013: "kraken", 2014: "nashor",
    2016: "deathcap", 2017: "archangel", 2018: "crownguard", 2019: "ionic_spark",
    2020: "morello", 2022: "blue", 2023: "vow", 2024: "adaptive", 2025: "visage",
    2027: "bramble", 2028: "stoneplate", 2029: "sunfire", 2031: "dragon_claw",
    2032: "evenshroud", 2034: "warmog", 2037: "last_whisper", 2038: "gauntlet",
    2039: "hand", 2040: "steadfast", 2041: "quicksilver", 2042: "flail",
    2044: "thief", 2045: "deathblade", 2046: "giant_slayer",
    6019: "zekes_herald", 6020: "randuins_omen", 6021: "chalice_of_power",
    6022: "zzrot_portal",
    6052: "moguls_mail", 6054: "deaths_defiance", 6057: "infinity_force",
    6058: "manazane", 6059: "gold_collector", 6060: "zhonyas_paradox",
    6061: "hullcrusher", 6065: "gambler", 6067: "talisman_of_ascension",
    6069: "fishbones", 6070: "mittens", 6071: "ludens_tempest",
    6072: "silvermere_dawn", 6075: "wits_end", 6076: "forbidden_idol",
    6079: "horizon_focus", 6080: "rapid_firecannon", 6083: "blighting_jewel",
    6084: "seekers_armguard", 6085: "lightshield_crest", 6086: "lich_bane",
    6087: "flickerblades", 6088: "statikk_shiv", 6089: "the_indomitable",
    6090: "titanic_hydra", 6091: "dawncore", 6092: "aegis_of_dawn",
    6093: "aegis_of_dusk", 6094: "void_gauntlet", 6095: "cappa_juice",
    6096: "hellfire_hatchet", 6098: "eternal_pact",
    9475: "scroll_of_the_beast", 9481: "horn",
    41901: "beach_pop_emblem", 41902: "classical_emblem", 41903: "heartsteel",
    41905: "illbeats_emblem", 41906: "ionic_emblem", 41907: "jazz_emblem",
    41908: "kda_emblem", 41909: "pentakill_emblem", 41910: "rock_emblem",
    41911: "true_damage_emblem", 41912: "arcanist_emblem", 41913: "bodyguard",
    41914: "choreographer_emblem", 41916: "frontman", 41917: "hitmaker_emblem",
    41918: "juggernaut_emblem", 41919: "manager_emblem", 41920: "renegade_emblem",
    41921: "slayer_emblem", 41922: "swiftstriker", 41923: "prodigy_emblem",
}


def source(directory, name):
    if directory:
        raw = (directory / name).read_bytes()
    else:
        with urllib.request.urlopen(SOURCE + name, timeout=20) as stream:
            raw = stream.read()
    header = json.loads(raw)
    if (header["version"], header["season"], header["setId"]) != ("19.19.4", "S20", "19"):
        raise ValueError(f"unexpected snapshot in {name}")
    return header["data"]


# Inspect all mapped items. Missing fields are meaningful too, e.g. the Rock
# emblem has critical *damage* in this snapshot in place of critical chance.
BASIC = {
    "生命上限": "hp", "%攻击速度": "speed", "护甲": "armor", "魔法抗性": "resist",
    "物理加成": "attack", "法术加成": "power", "法力回复": "regen", "%伤害增幅": "amp",
    "%全能吸血": "vamp", "%伤害减免": "durability", "%暴击率": "crit", "%暴击倍率": "crit_extra",
}
# These bonuses live in the effect implementation or the passive description.
# Infinity Force has an empty basicDesc. Preserve the upstream values explicitly.
EXPLAINED = {
    (2003, "vamp"): (0, 15), (2006, "vamp"): (0, 20),
    (2039, "attack"): (18, 0), (2039, "power"): (18, 0),
    (2088, "attack"): (35, 0), (2088, "power"): (35, 0),
    (2040, "durability"): (5, 0), (2089, "durability"): (10, 0),
    (6057, "hp"): (300, 0),
    **{(6057, k): (30, 0) for k in ("speed", "armor", "resist", "attack", "power")},
}
REVIEWED = {
    (2014, "speed"), (2040, "hp"), (2074, "hp"), (6080, "amp"),
    (6084, "armor"), (6084, "resist"), (6084, "vamp"),
    (41910, "crit"), (41910, "crit_extra"), (41917, "armor"), (41917, "resist"),
}


def equipment_changes(gear, items):
    engine = {
        **json.loads((CORE / "src/study/gear.data").read_text()),
        **json.loads((CORE / "src/study/extended.data").read_text()),
    }
    result, reviewed = [], set()
    for it in items:
        iid, tag = it["id"], it["tag"]
        parsed = {}
        for token in gear[str(iid)]["basicDesc"].split():
            part = re.fullmatch(r"\+(\d+)(.+)", token)
            if not part or part[2] not in BASIC or BASIC[part[2]] in parsed:
                raise ValueError(f"unrecognized or repeated stat on item {iid}: {token}")
            parsed[BASIC[part[2]]] = int(part[1])
        for field in BASIC.values():
            key = (iid, field)
            old, value = engine[tag].get(field, 0), parsed.get(field, 0)
            if old == value:
                continue
            if EXPLAINED.get(key) == (old, value):
                reviewed.add(key)
            elif key in REVIEWED and (field in parsed or key == (41910, "crit")):
                reviewed.add(key)
                result.append(dict(tag=tag, field=field, old=old, value=value))
            else:
                raise ValueError(f"review item {iid} ({tag}) {field}: {old} -> {value}")
    missing = (set(EXPLAINED) | REVIEWED) - reviewed
    if missing:
        raise ValueError(f"item exceptions no longer applicable: {sorted(missing)}")
    return result


def generate(directory):
    cards, jobs, races, gear = [source(directory, x + ".js") for x in ("chess", "job", "race", "equip")]
    units = json.loads((CORE / "src/client.data").read_text())["units"]
    tags = {v.get("gear") for v in json.loads((CORE / "src/season/items.data").read_text())}
    traits = {int(i): v for i, v in {**jobs, **races}.items()}
    visible = {int(i[1:]) for i, v in cards.items() if v["showHeroTag"] == "1" and i.startswith("1")}
    if visible != set(HERO_IDS) or len(visible) != len(units) or len(units) != len(HERO_IDS):
        raise ValueError("form IDs changed")
    heroes, patches, speed_patches = [], [], []
    for key, gid in enumerate(HERO_IDS):
        base = units[key]
        rows = [cards[str(star * 10000 + gid)] for star in (1, 2, 3)]
        one = rows[0]
        ids = sorted({int(x) for x in (one["class"] + "|" + one["species"]).split("|") if x != "-1"})
        mask = sum(1 << GROUPS.index(i) for i in ids if i in GROUPS)
        if (not set(ids).issubset(traits) or mask != base["groups"] or base["key"] != key
                or any(r["name"] != one["name"] for r in rows)):
            raise ValueError(f"invalid key or trait membership for {gid}")
        heroes.append(dict(id=gid, key=key, name=one["name"], traits=ids))
        # 12 comparable fields per form. Do not replace synthetic charge counters with zero mana.
        panel = dict(hp=[int(r["initHP"]) for r in rows], ad=[int(r["initAttackDamage"]) for r in rows],
                     speed=int(Decimal(one["attackSpeed"]) * 100), armor=int(one["armor"]),
                     resist=int(one["magicResist"]), reach=int(one["attackRange"]),
                     start=int(one["initMP"]), cap=int(one["maxMP"]))
        # A panel shared across all stars hides Jhin's 3-star attack speed.
        # Check each rank explicitly and fail if another scalar starts varying.
        for n, row in enumerate(rows):
            for name in ("armor", "magicResist", "attackRange", "initMP", "maxMP"):
                if row[name] != one[name]:
                    raise ValueError(f"star-specific {name} for {gid}, rank {n + 1}")
            speed = Decimal(row["attackSpeed"]) * 100
            if speed != int(speed):
                raise ValueError(f"inexact attack speed for {gid}")
            if int(speed) != panel["speed"]:
                speed_patches.append(dict(key=key, field="speed", index=n, old=panel["speed"],
                                          value=int(speed), apply=True))
        for field, values in panel.items():
            for n, value in enumerate(values if isinstance(values, list) else [values]):
                old = base[field][n] if isinstance(values, list) else base[field]
                if old != value:
                    counter = key in (55, 92) and field in ("start", "cap")
                    patches.append(dict(key=key, field=field, index=n, old=old, value=value, apply=not counter))
    mappings = ITEMS.copy()
    names = {gear[str(i)]["name"]: tag for i, tag in ITEMS.items() if 2000 <= i < 2050}
    for i, row in gear.items():
        if row["name"].startswith("光明版") and row["name"][3:] in names:
            mappings[int(i)] = "radiant_" + names[row["name"][3:]]
    items = []
    for i, tag in sorted(mappings.items()):
        if tag not in tags:
            raise ValueError(f"unknown engine gear {tag}")
        row = gear[str(i)]
        items.append(dict(id=i, name=row["name"], tag=tag, trait_id=int(row["fetterID"] or 0) or None))
    bonuses = [dict(id=i, name=r["name"], thresholds=[int(x) for x in r["numList"].split("|")],
                    group=GROUPS.index(i) if i in GROUPS else None) for i, r in sorted(traits.items())]
    jhin = [ranked(cards, HERO_IDS, 55, part) for part in range(3)]
    mechanics = coefficients(cards, HERO_IDS, traits, gear)
    # Verified Stats.power/shield/heal overrides derived directly from chess.js skillBriefValue.
    skill_specs = [
        (6, "heal", 0, (1, 1, 1)),
        (15, "shield", 0, (1, 1, 1)),
        (20, "heal", 0, (1, 1, 1)),
        (21, "power", 0, (1, 1, 1)),
        (28, "power", 0, (2, 2, 2)),
        (41, "shield", 0, (1, 1, 1)),
        (46, "power", 0, (1, 1, 1)),
        (53, "heal", 0, (1, 1, 1)),
        (53, "power", 1, (1, 1, 1)),
        (58, "shield", 0, (1, 1, 1)),
        (62, "heal", 0, (1, 1, 1)),
        (68, "heal", 0, (1, 1, 1)),
        (69, "power", 0, (1, 1, 1)),
        (70, "heal", 0, (1, 1, 1)),
        (87, "power", 2, mechanics["vi_punches"]),
        (92, "shield", 0, (1, 1, 1)),
    ]
    skill_patches = []
    for key, field, part_idx, scale in skill_specs:
        vals = [x * mul for x, mul in zip(ranked(cards, HERO_IDS, key, part_idx), scale)]
        for n, value in enumerate(vals):
            old = units[key][field][n]
            if old != value:
                skill_patches.append(dict(key=key, field=field, index=n, old=old, value=value, apply=True))
    item_patches = equipment_changes(gear, items)
    return {"heroes": heroes, "items": items, "traits": bonuses}, {
        "patches": patches,
        "speed_patches": speed_patches,
        "skill_patches": skill_patches,
        "item_patches": item_patches,
        "violin": jhin[0],
        "fourth_ap": jhin[1],
        "fourth_ad": jhin[2],
        "mechanics": mechanics,
    }


def render(obj):
    # One entry per line keeps changes to a single hero reviewable.
    rows = []
    for name, values in obj.items():
        if isinstance(values, dict):
            rows.append(f'  "{name}": {{\n    ' + ',\n    '.join(
                f'"{k}": {json.dumps(v)}' for k, v in values.items()) + '\n  }')
            continue
        parts = [json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in values]
        rows.append(f'  "{name}": [\n    ' + ',\n    '.join(parts) + '\n  ]')
    return '{\n' + ',\n'.join(rows) + '\n}\n'


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source-dir", type=Path, help="read chess, equip, race and job .js files offline")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    catalog, patch = generate(args.source_dir)
    for path, obj in [(ROOT / "data/catalog.json", catalog), (CORE / "src/jcc-19.4.json", patch)]:
        text = render(obj)
        if args.check:
            if path.read_text(encoding="utf-8") != text:
                raise SystemExit(f"snapshot drift: {path.name}")
        else:
            path.write_text(text, encoding="utf-8")
    print({k:len(v) for k,v in catalog.items()}, {k:len(v) for k,v in patch.items() if k.endswith("patches")})


if __name__ == "__main__":
    main()
