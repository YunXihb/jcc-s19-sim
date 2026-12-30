#!/usr/bin/env python3
"""Regenerate the pinned numerical snapshot. No client or artwork is needed."""
import argparse
from decimal import Decimal
import json
from pathlib import Path
import urllib.request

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
    2045: "deathblade", 2046: "giant_slayer",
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


def generate(directory):
    cards, jobs, races, gear = [source(directory, x + ".js") for x in ("chess", "job", "race", "equip")]
    units = json.loads((CORE / "src/client.data").read_text())["units"]
    tags = {v.get("gear") for v in json.loads((CORE / "src/season/items.data").read_text())}
    traits = {int(i): v for i, v in {**jobs, **races}.items()}
    visible = {int(i[1:]) for i, v in cards.items() if v["showHeroTag"] == "1" and i.startswith("1")}
    if visible != set(HERO_IDS) or len(visible) != len(units) or len(units) != len(HERO_IDS):
        raise ValueError("form IDs changed")
    heroes, patches = [], []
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
    jhin = [[int(x) for x in v.split("/")] for v in cards["14556"]["skillBriefValue"].split("|")]
    if len(jhin) != 3 or any(len(v) != 3 for v in jhin):
        raise ValueError("skill structure changed")
    return {"heroes": heroes, "items": items, "traits": bonuses}, {
        "patches": patches, "violin": jhin[0], "fourth_ap": jhin[1], "fourth_ad": jhin[2]
    }


def render(obj):
    # One entry per line keeps changes to a single hero reviewable.
    rows = []
    for name, values in obj.items():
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
    print({k:len(v) for k,v in catalog.items()}, "fields changed", len(patch["patches"]))


if __name__ == "__main__":
    main()
