#!/usr/bin/env python3
"""Read-only patch intake: distinguish published notices from actual table changes."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
BASE = "https://game.gtimg.cn/images/lol/act/jkzlk/js"
INDEX = BASE + "/config/versiondataconfig.js"
FIELDS = {"chess.js": "herourl", "equip.js": "equipurl", "job.js": "joburl", "race.js": "raceurl"}
PIN = "19.19.4"
# Ignore only presentation-only fields; never ignore shape, membership or descriptions.
PRESENTATION = {"picture", "picture_little", "skillIcon", "icon", "icon_dark", "color"}


def read_json(raw):
    return json.loads(raw)


def select_latest(index):
    if not isinstance(index, list):
        raise ValueError("version index must be an array")
    rows = [r for r in index if isinstance(r, dict) and
            str(r.get("mode")) == "19" and r.get("season") == "S20" and
            r.get("name") == "棱彩音乐盛典" and r.get("lang") == "CN"]
    newest = [r for r in rows if r.get("is_newest_version") in (1, "1")]
    if len(newest) != 1:
        raise ValueError("expected exactly one latest Chinese standard S19 row")
    row = newest[0]
    ver = row.get("version")
    if not isinstance(ver, str) or not re.fullmatch(r"19\.19\.\d+(?:[a-z])?", ver):
        raise ValueError("unexpected S19 snapshot version")
    for name, field in FIELDS.items():
        if row.get(field) != f"/19/{ver}-S20/{name}":
            raise ValueError(f"unexpected snapshot path for {field}")
    return row


def parse_table(raw, version, name):
    obj = read_json(raw)
    if not isinstance(obj, dict) or (obj.get("version"), obj.get("season"), obj.get("setId")) != (version, "S20", "19"):
        raise ValueError(f"{name}: snapshot header mismatch")
    data = obj.get("data")
    if not isinstance(data, dict) or not data or any(not isinstance(row, dict) for row in data.values()):
        raise ValueError(f"{name}: missing or invalid data")
    return data


def audited_table(old_raw, new_raw, name, version):
    old, new = parse_table(old_raw, PIN, name), parse_table(new_raw, version, name)
    changed = []
    for key in sorted(old.keys() & new.keys()):
        before, after = old[key], new[key]
        fields = sorted((before.keys() | after.keys()) - PRESENTATION)
        delta = {}
        for field in fields:
            if field not in before or field not in after or before[field] != after[field]:
                delta[field] = {"before": before.get(field), "after": after.get(field),
                                "before_present": field in before, "after_present": field in after}
        if delta:
            changed.append({"id": key, "fields": delta})
    return {
        "baseline_sha256": hashlib.sha256(old_raw).hexdigest(),
        "candidate_sha256": hashlib.sha256(new_raw).hexdigest(),
        "baseline_rows": len(old), "candidate_rows": len(new),
        "added": sorted(new.keys() - old.keys()), "removed": sorted(old.keys() - new.keys()),
        "changed": changed,
    }


def audit(index_raw, baseline, candidate):
    row = select_latest(read_json(index_raw))
    version = row["version"]
    tables = {name: audited_table(baseline[name], candidate[name], name, version) for name in FIELDS}
    content_changed = any(t["added"] or t["removed"] or t["changed"] for t in tables.values())
    byte_changed = any(t["baseline_sha256"] != t["candidate_sha256"] for t in tables.values())
    return {
        "baseline_version": PIN, "candidate_version": version,
        "index_sha256": hashlib.sha256(index_raw).hexdigest(),
        "indexed_start": row.get("version_start_time"),
        "status": ("new_version" if version != PIN else
                   "same_version_changed" if byte_changed else "unchanged"),
        "data_changed": content_changed, "tables": tables,
    }


def fetch(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return response.read()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index-file", type=Path, help="saved official version index (otherwise fetch)")
    parser.add_argument("--baseline-dir", required=True, type=Path, help="four pinned 19.19.4 tables")
    parser.add_argument("--candidate-dir", type=Path, help="four files matching the indexed latest version (otherwise fetch)")
    args = parser.parse_args(argv)
    try:
        index = args.index_file.read_bytes() if args.index_file else fetch(INDEX)
        row = select_latest(read_json(index))
        baseline = {name: (args.baseline_dir / name).read_bytes() for name in FIELDS}
        # A table with the same label but newer bytes is a candidate, not the pinned baseline.
        notes = (ROOT / "docs/校准与实测.md").read_text(encoding="utf-8")
        for name, raw in baseline.items():
            if f"/{name}) | `{hashlib.sha256(raw).hexdigest()}`" not in notes:
                raise ValueError(f"{name}: baseline does not match pinned provenance")
        candidate = {name: (args.candidate_dir / name).read_bytes() if args.candidate_dir
                     else fetch(BASE + row[FIELDS[name]]) for name in FIELDS}
        print(json.dumps(audit(index, baseline, candidate), ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError) as error:
        print(f"patch audit: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
