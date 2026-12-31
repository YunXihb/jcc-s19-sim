#!/usr/bin/env python3
"""Generate a *case H only* historical numerical overlay for an isolated build.

No file from the source checkout is modified. This is not a general historical
ruleset: the three overrides are restricted to the one-star coefficients that
are confirmed by the December 17 and 24 patch announcements.
"""
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CASE_SHA = "8abadda2542f70d47bade9023304b48862f27e6101c479ab21d65a26e0ce6ba3"
PROFILE_SHA = "6da3361017715d5c85ce0ae38cd0203522652fcc9d1b2a8b92d7fe1c88cc7983"
HASHES = {
    "19.19.1": {
        "chess.js": "20cd40463f6b63bb83ae10bc47a9a6c698299af4fa877b5f3a6fd28f5b789b89",
        "equip.js": "7b827428c1fa019b4d0bdf2e27424fac7963036968d34c5356c498734d008366",
        "job.js": "b834177a6ac8112cf9cf4b2da602f0913e0df456462100091f57f2af2cbedae5",
        "race.js": "8a1af48642a2fa736f9ee5ab3ad8b24a4928d150e60f7cf5dfc45c43dae5a580",
    },
    "19.19.4": {
        "chess.js": "a607afc6f35917492e39f48be48a77ae3a1457e9a86142fd0f1f155d13250058",
        "equip.js": "741d13fc4aa77026830ecf8c25067292c6bedc5ca1e2211d2486ac06f4dd5222",
        "job.js": "bef2194a7706058cdb8d5911ea6501d739d5d0ec31b95a76e9de6b896402505f",
        "race.js": "2d36a0d6798c224cdaa4c174d8a6858195e8c91535cbd262721634b592ecda50",
    },
}
# Historical rows correspond to the EXACT recorded ranks, not generic names.
ROWS = {"21554": "凯南", "11562": "芸阿娜", "11563": "吉格斯", "12567": "萨勒芬妮"}
PANEL = ("id", "name", "heroPaint", "class", "species", "armor", "magicResist",
         "initHP", "initAttackDamage", "attackRange", "attackSpeed",
         "criticalStrikeChance", "initMP", "maxMP", "price")
# (profile field, row, tooltip coefficient index, 19.19.1, 19.19.4)
COEFFICIENTS = (
    ("ziggs_passive", "11563", 0, 37, 33),
    ("seraphine_main", "12567", 0, 550, 470),
    ("seraphine_note", "12567", 1, 20, 18),
)
TRAITS = {"job.js": ("352", "353", "363"), "race.js": ("505", "512", "513", "523")}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def load_tables(directory, version):
    tables = {}
    for filename, expected in HASHES[version].items():
        raw = (directory / filename).read_bytes()
        if sha(raw) != expected:
            raise ValueError(f"{version}/{filename}: snapshot SHA-256 mismatch")
        obj = json.loads(raw)
        if str(obj["version"]) != version or str(obj["season"]) != "S20" or str(obj["setId"]) != "19":
            raise ValueError(f"{version}/{filename}: unexpected snapshot header")
        tables[filename] = obj["data"]
    return tables


def check_case(case_bytes):
    if sha(case_bytes) != CASE_SHA:
        raise ValueError("historical overlay is only for the byte-pinned H case")


def row_value(row, index):
    return int(row["skillBriefValue"].split("|")[index].split("/")[0])


def changed_fields(old, new):
    return sorted(k for k in set(old) | set(new) if old.get(k) != new.get(k))


def build_overlay(profile, historical, current):
    old_chess = historical["chess.js"]
    new_chess = current["chess.js"]
    evidence = {"panels": [], "items": [], "traits": [], "changes": []}
    for key, name in ROWS.items():
        a, b = old_chess[key], new_chess[key]
        if a["name"] != name or b["name"] != name:
            raise ValueError(f"{key}: unexpected hero row")
        if any(a[k] != b[k] for k in PANEL):
            raise ValueError(f"{name}: different base panel; revise scoped experiment")
        evidence["panels"].append({"row": key, "name": name, "same_fields": list(PANEL)})
    for key in ("1002", "1006"):
        a, b = historical["equip.js"][key], current["equip.js"][key]
        # Ignore additional image/link presentation fields only.
        delta = [k for k in changed_fields(a,b)
                 if not any(p in k.lower() for p in ("image","picture","icon","url"))]
        if delta:
            raise ValueError(f"Equipment {key}: unexpected changed fields {delta}")
        evidence["items"].append({"id": key, "name": a["name"], "same_values": True})
    for filename, keys in TRAITS.items():
        for key in keys:
            a, b = historical[filename][key], current[filename][key]
            delta = [k for k in changed_fields(a,b)
                     if not any(p in k.lower() for p in ("image","picture","icon","url"))]
            # Only Seraphine's independent musician group is at an active tier.
            # Duplicated one-star Seraphine does not increase distinct units.
            active = key == "523"
            if active and delta:
                raise ValueError(f"Active trait {key}: source changed")
            evidence["traits"].append({"id": key, "name": a["name"],
                "active_in_H": active, "changed_fields": delta})
    # The exact H fixture has a two-star Kennen and one-star Yunara.
    for key in ("21554", "11562"):
        if old_chess[key]["skillBriefValue"] != new_chess[key]["skillBriefValue"]:
            raise ValueError(f"{key}: unexpected affected skill")
    overlay = deepcopy(profile)
    for field, key, index, expected_old, expected_current in COEFFICIENTS:
        hist, cur = row_value(old_chess[key], index), row_value(new_chess[key], index)
        if (hist, cur) != (expected_old, expected_current) or profile["mechanics"][field][0] != cur:
            raise ValueError(f"{field}: source or engine value drift")
        overlay["mechanics"][field][0] = hist
        evidence["changes"].append({"field": field, "source_row": key, "index": 0,
                                    "current": cur, "historical": hist})
    return overlay, evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--historical-dir", required=True, type=Path)
    parser.add_argument("--baseline-dir", required=True, type=Path)
    parser.add_argument("--case", type=Path, default=ROOT/"examples/observed-timed.json")
    parser.add_argument("--output", type=Path, required=True,
                        help="new output file only; do not point at a repository profile")
    args = parser.parse_args()
    if args.output.exists() or args.output.is_symlink():
        parser.error("refuse to overwrite an existing file")
    if ROOT in args.output.resolve().parents and (ROOT/"out").resolve() not in args.output.resolve().parents:
        parser.error("inside source checkout, output is allowed only beneath ignored out/")
    check_case(args.case.read_bytes())
    profile_path = ROOT/"crates/s19-core/src/jcc-19.4.json"
    raw = profile_path.read_bytes()
    if sha(raw) != PROFILE_SHA:
        raise ValueError("current numerical profile SHA-256 mismatch")
    old = load_tables(args.historical_dir, "19.19.1")
    current = load_tables(args.baseline_dir, "19.19.4")
    overlay, evidence = build_overlay(json.loads(raw), old, current)
    encoded = (json.dumps(overlay, ensure_ascii=False, indent=2) + "\n").encode()
    with args.output.open("xb") as dest:
        dest.write(encoded)
    print(json.dumps({"scope": "H retrospective experiment only; not a full historical profile",
                      "case_sha256": CASE_SHA, "snapshots": HASHES,
                      "current_profile_sha256": sha(raw), "overlay_sha256": sha(encoded),
                      **evidence}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
