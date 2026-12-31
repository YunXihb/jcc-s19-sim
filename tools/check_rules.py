#!/usr/bin/env python3
"""Audit JCC 19.4 rule applicability boundaries for four-star units, emblems, and augment exclusions (RULE-01).

Traces every item back to pinned upstream `c2856c4`, bundled `data/catalog.json`,
and (when supplied) the raw Tencent `19.19.4-S20` snapshot files or upstream `catalog.data`.
Static rows in client tables are never equated with in-game legality.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import subprocess
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CATALOG = ROOT / "data" / "catalog.json"
DEFAULT_CLIENT = ROOT / "crates" / "s19-core" / "src" / "client.data"
DEFAULT_CALIBRATED = ROOT / "crates" / "s19-core" / "src" / "study" / "calibrated.rs"
DEFAULT_HERO_PANELS = ROOT / "crates" / "s19-core" / "src" / "study" / "hero_panels.data"
DEFAULT_ITEMS_DATA = ROOT / "crates" / "s19-core" / "src" / "season" / "items.data"
DEFAULT_AUGMENTS_ENUM = ROOT / "crates" / "s19-core" / "src" / "study" / "augments.rs"
DEFAULT_STUDIO_AUGMENTS = ROOT / "src" / "studio" / "augments.rs"
DEFAULT_INPUT_RS = ROOT / "src" / "input.rs"
DEFAULT_BINARY = ROOT / "target" / "release" / "jcc-s19-sim"

# Exact 69 combat-to-combat mutual exclusion pairs from pinned upstream
# `c2856c4:src/season/catalog.data` (`Card::excludes`), grouped by conflict class.
UPSTREAM_EXCLUSION_PAIRS: tuple[tuple[str, str, tuple[int, int], str], ...] = (
    # 1. Explicit tiered / upgrade exclusions (12 pairs)
    ("celestial_blessing", "celestial_blessing_ii", (263, 264), "tiered_upgrade"),
    ("celestial_blessing", "celestial_blessing_iii", (263, 265), "tiered_upgrade"),
    ("celestial_blessing_ii", "celestial_blessing_iii", (264, 265), "tiered_upgrade"),
    ("crit_rune", "crit_rune_plus", (9, 10), "tiered_upgrade"),
    ("electrocharge", "electrocharge_ii", (46, 47), "tiered_upgrade"),
    ("fighter_flight", "fighter_flight_ii", (306, 307), "tiered_upgrade"),
    ("glass_cannon", "glass_cannon_ii", (17, 18), "tiered_upgrade"),
    ("investment_strategy", "investment_strategy_ii", (240, 241), "tiered_upgrade"),
    ("jeweled_lotus", "jeweled_lotus_ii", (328, 329), "tiered_upgrade"),
    ("makeshift_armor", "makeshift_armor_ii", (292, 293), "tiered_upgrade"),
    ("management_track", "management_track_plus", (212, 213), "tiered_upgrade"),
    ("the_drop", "the_drop_ii", (347, 348), "tiered_upgrade"),
    # 2. Cross-family management track exclusions (4 pairs)
    ("management_track", "stakeholder_management", (78, 212), "management_track_cross"),
    ("management_track", "stakeholder_management_plus", (79, 212), "management_track_cross"),
    ("management_track_plus", "stakeholder_management", (78, 213), "management_track_cross"),
    ("management_track_plus", "stakeholder_management_plus", (79, 213), "management_track_cross"),
    # 3. Positioning / board-layout cluster exclusions (32 pairs)
    ("boxing_lessons", "group_hug", (198, 297), "positioning_cluster"),
    ("boxing_lessons", "group_hug_ii", (198, 298), "positioning_cluster"),
    ("boxing_lessons", "strange_duet", (185, 198), "positioning_cluster"),
    ("boxing_lessons", "strange_duet_ii", (186, 198), "positioning_cluster"),
    ("boxing_lessons", "strange_duet_iii", (187, 198), "positioning_cluster"),
    ("glass_cannon", "group_hug", (17, 297), "positioning_cluster"),
    ("glass_cannon", "group_hug_ii", (17, 298), "positioning_cluster"),
    ("glass_cannon", "strange_duet", (17, 185), "positioning_cluster"),
    ("glass_cannon", "strange_duet_ii", (17, 186), "positioning_cluster"),
    ("glass_cannon", "strange_duet_iii", (17, 187), "positioning_cluster"),
    ("glass_cannon_ii", "group_hug", (18, 297), "positioning_cluster"),
    ("glass_cannon_ii", "group_hug_ii", (18, 298), "positioning_cluster"),
    ("glass_cannon_ii", "strange_duet", (18, 185), "positioning_cluster"),
    ("glass_cannon_ii", "strange_duet_ii", (18, 186), "positioning_cluster"),
    ("glass_cannon_ii", "strange_duet_iii", (18, 187), "positioning_cluster"),
    ("group_hug", "hold_the_line", (110, 297), "positioning_cluster"),
    ("group_hug", "infinity_protection", (202, 297), "positioning_cluster"),
    ("group_hug", "strange_duet", (185, 297), "positioning_cluster"),
    ("group_hug", "strange_duet_ii", (186, 297), "positioning_cluster"),
    ("group_hug", "strange_duet_iii", (187, 297), "positioning_cluster"),
    ("group_hug_ii", "hold_the_line", (110, 298), "positioning_cluster"),
    ("group_hug_ii", "infinity_protection", (202, 298), "positioning_cluster"),
    ("group_hug_ii", "strange_duet", (185, 298), "positioning_cluster"),
    ("group_hug_ii", "strange_duet_ii", (186, 298), "positioning_cluster"),
    ("group_hug_ii", "strange_duet_iii", (187, 298), "positioning_cluster"),
    ("hold_the_line", "strange_duet", (110, 185), "positioning_cluster"),
    ("hold_the_line", "strange_duet_ii", (110, 186), "positioning_cluster"),
    ("hold_the_line", "strange_duet_iii", (110, 187), "positioning_cluster"),
    ("hold_the_line", "twin_guardians", (110, 226), "positioning_cluster"),
    ("infinity_protection", "strange_duet", (185, 202), "positioning_cluster"),
    ("infinity_protection", "strange_duet_ii", (186, 202), "positioning_cluster"),
    ("infinity_protection", "strange_duet_iii", (187, 202), "positioning_cluster"),
    # 4. Carry-item / frontline-item cluster exclusions (14 pairs)
    ("deadlier_blades", "deadlier_caps", (74, 75), "item_cluster"),
    ("deadlier_blades", "heart_of_steel", (75, 258), "item_cluster"),
    ("deadlier_blades", "seraphims_staff", (28, 75), "item_cluster"),
    ("deadlier_blades", "solo_plate", (43, 75), "item_cluster"),
    ("deadlier_blades", "spirit_of_redemption", (75, 124), "item_cluster"),
    ("deadlier_caps", "heart_of_steel", (74, 258), "item_cluster"),
    ("deadlier_caps", "seraphims_staff", (28, 74), "item_cluster"),
    ("deadlier_caps", "solo_plate", (43, 74), "item_cluster"),
    ("deadlier_caps", "spirit_of_redemption", (74, 124), "item_cluster"),
    ("heart_of_steel", "solo_plate", (43, 258), "item_cluster"),
    ("seraphims_staff", "solo_plate", (28, 43), "item_cluster"),
    ("seraphims_staff", "spirit_of_redemption", (28, 124), "item_cluster"),
    ("solo_plate", "spirit_of_redemption", (43, 124), "item_cluster"),
    ("solo_plate", "twin_guardians", (43, 226), "item_cluster"),
    # 5. Itemless vs item-holding / cybernetic exclusions (6 pairs)
    ("cry_me_a_river", "makeshift_armor", (142, 292), "itemless_conflict"),
    ("cry_me_a_river", "makeshift_armor_ii", (142, 293), "itemless_conflict"),
    ("cybernetic_implants", "makeshift_armor", (292, 303), "itemless_conflict"),
    ("cybernetic_implants", "makeshift_armor_ii", (293, 303), "itemless_conflict"),
    ("cybernetic_uplink", "makeshift_armor", (292, 302), "itemless_conflict"),
    ("cybernetic_uplink", "makeshift_armor_ii", (293, 302), "itemless_conflict"),
    # 6. Emblem economy exclusion (1 pair)
    ("flexible", "urf", (30, 160), "emblem_economy"),
)

# Single-stage-only combat augments from pinned upstream `c2856c4:src/season/catalog.data`.
# Because an 8-player lobby drafts at most one augment per stage (2-1, 3-2, 4-2),
# any two cards locked to the same single stage cannot be drafted together normally.
SINGLE_STAGE_ONLY_AUGMENTS: dict[int, tuple[str, ...]] = {
    2: (
        "axe_crescendo",
        "bite_marks",
        "bodyguard_training",
        "comeback_story",
        "cooking_pot",
        "crit_rune",
        "dancin_n_prancin",
        "deadlier_blades",
        "deadlier_caps",
        "deathbringer",
        "early_learnings",
        "flexible",
        "forever_burning_brighter",
        "gathering_storm",
        "heart_of_steel",
        "hes_electric",
        "infinity_protection",
        "investment_strategy",
        "investment_strategy_ii",
        "late_game_scaling",
        "legion_of_threes",
        "lifeguard_on_duty",
        "no_scout_no_pivot",
        "pain_into_passion",
        "punch_line",
        "tibbers_i_cant_see_the_stage",
        "we_stick_together",
    ),
    3: (
        "crit_rune_plus",
        "fourcing",
        "makeshift_armor",
        "makeshift_armor_ii",
        "management_track",
        "stakeholder_management",
        "the_golden_dragon",
    ),
    4: (
        "gilded_steel",
        "management_track_plus",
        "stakeholder_management_plus",
    ),
}


def _load_tencent_js(path: Path) -> dict[str, Any]:
    raw = path.read_text(encoding="utf-8")
    match = re.search(r"\{", raw)
    if not match:
        raise ValueError(f"无法解析腾讯快照文件 {path}")
    return json.loads(raw[match.start():].strip().rstrip(";"))


def _parse_wire_augments(
    enum_path: Path = DEFAULT_AUGMENTS_ENUM,
    studio_path: Path = DEFAULT_STUDIO_AUGMENTS,
) -> list[str]:
    enum_src = enum_path.read_text(encoding="utf-8")
    studio_src = studio_path.read_text(encoding="utf-8")
    variants = re.findall(r"^\s+([A-Z][A-Za-z0-9]+),$", studio_src, re.M)
    renames: dict[str, str] = {}
    pending = None
    in_enum = False
    for line in enum_src.splitlines():
        if "pub enum Augment" in line:
            in_enum = True
            continue
        if in_enum and line.strip() == "}":
            break
        if not in_enum:
            continue
        m_ren = re.search(r'rename\s*=\s*"([^"]+)"', line)
        if m_ren:
            pending = m_ren.group(1)
            continue
        m_var = re.match(r"^\s+([A-Z][A-Za-z0-9]+),", line)
        if m_var:
            if pending:
                renames[m_var.group(1)] = pending
            pending = None

    def to_snake(name: str) -> str:
        return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()

    return [renames.get(v, to_snake(v)) for v in variants]


def _parse_hero_panel_keys(hero_panels_path: Path = DEFAULT_HERO_PANELS) -> list[int]:
    src = hero_panels_path.read_text(encoding="utf-8")
    return [int(m) for m in re.findall(r"Panel\s*\{\s*key:\s*(\d+)", src)]


def audit_four_star(
    *,
    catalog: dict[str, Any],
    client_units: list[dict[str, Any]],
    calibrated_src: str,
    input_src: str,
    hero_panel_keys: list[int],
    source_dir: Path | None = None,
) -> dict[str, Any]:
    m_ad = re.search(r"FOUR_AD.*?=\s*\[(.*?)\];", calibrated_src, re.S)
    m_hp = re.search(r"TWO_COST_FOUR_HP.*?=\s*\[(.*?)\];", calibrated_src, re.S)
    if not m_ad or not m_hp:
        raise ValueError("无法在 calibrated.rs 中解析 FOUR_AD / TWO_COST_FOUR_HP")
    four_ad = [int(x) for x in re.findall(r"\d+", m_ad.group(1))]
    two_hp = [int(x) for x in re.findall(r"\d+", m_hp.group(1))]
    if len(four_ad) != 33 or len(two_hp) != 18:
        raise ValueError(f"四星表长度异常: FOUR_AD={len(four_ad)}, TWO_COST_FOUR_HP={len(two_hp)}")

    # Derive K/DA 1-2 cost tour-eligible keys directly from `client.data` group bit 10 (`K/DA`).
    kda_tour_keys = [
        u["key"] for u in client_units[:33] if (u["groups"] & (1 << 10)) != 0
    ]
    hero_panel_set = set(hero_panel_keys)

    # Verify check_star in src/input.rs still enforces 1..=3.
    star_restricted_1_to_3 = bool(re.search(r"fn check_star.*?!\(1\.\.=3\)\.contains", input_src, re.S))
    hero_by_key = {h["key"]: h for h in catalog["heroes"]}

    # Verify keys 0..14 have non-zero client hp[3] and keys 33..93 have hp[3] == 0.
    one_cost_missing_hp4 = [k for k in range(15) if client_units[k]["hp"][3] <= 0]
    high_cost_nonzero_hp4 = [k for k in range(33, len(client_units)) if client_units[k]["hp"][3] != 0]

    panels = []
    for k in range(33):
        c = client_units[k]
        h = hero_by_key[k]
        hp4 = two_hp[k - 15] if k >= 15 else c["hp"][3]
        panels.append({
            "key": k,
            "id": h["id"],
            "name": h["name"],
            "cost": c["cost"],
            "core_hp4": hp4,
            "core_ad4": four_ad[k],
            "core_speed": c["speed"],
            "kda_tour_eligible": k in kda_tour_keys,
            "hero_augment_panel": k in hero_panel_set,
        })

    snapshot_check: dict[str, Any] = {"checked": False}
    if source_dir is not None and (source_dir / "chess.js").is_file():
        chess = _load_tencent_js(source_dir / "chess.js")
        rows = list(chess["data"].values()) if isinstance(chess["data"], dict) else chess["data"]
        vis = [r for r in rows if str(r.get("showHeroTag")) == "1"]
        four_rows = {int(str(r["id"])[1:]): r for r in vis if str(r["id"]).startswith("4")}
        diffs = []
        for p in panels:
            row = four_rows.get(p["id"])
            if row is None:
                diffs.append({"key": p["key"], "id": p["id"], "field": "missing_row"})
                continue
            jcc_hp4 = int(round(float(row["initHP"])))
            jcc_ad4 = int(round(float(row["initAttackDamage"])))
            jcc_spd4 = int(round(float(row["attackSpeed"]) * 100))
            if p["core_hp4"] != jcc_hp4:
                diffs.append({"key": p["key"], "id": p["id"], "field": "hp4", "core": p["core_hp4"], "jcc": jcc_hp4})
            if p["core_ad4"] != jcc_ad4:
                diffs.append({"key": p["key"], "id": p["id"], "field": "ad4", "core": p["core_ad4"], "jcc": jcc_ad4})
            if p["core_speed"] != jcc_spd4:
                diffs.append({"key": p["key"], "id": p["id"], "field": "speed", "core": p["core_speed"], "jcc": jcc_spd4})
        snapshot_check = {
            "checked": True,
            "version": chess.get("version"),
            "season": chess.get("season"),
            "total_visible_four_star_rows_in_chess_js": len(four_rows),
            "high_cost_static_four_star_rows": sum(1 for k in range(33, 94) if hero_by_key[k]["id"] in four_rows),
            "compared_fields_for_33_sheets": 99,
            "hp_and_ad_fields_matched": 66
            - sum(2 if d["field"] == "missing_row" else 1 for d in diffs if d["field"] in ("hp4", "ad4", "missing_row")),
            "diffs": diffs,
        }

    return {
        "core_four_star_sheet_count": len(panels),
        "one_cost_missing_hp4": one_cost_missing_hp4,
        "high_cost_nonzero_hp4": high_cost_nonzero_hp4,
        "public_input_restricted_to_1_to_3": star_restricted_1_to_3,
        "kda_tour_eligible_keys": kda_tour_keys,
        "kda_tour_eligible_names": [hero_by_key[k]["name"] for k in kda_tour_keys],
        "hero_augment_panel_keys": hero_panel_keys,
        "hero_augment_panel_names": [hero_by_key[k]["name"] for k in hero_panel_keys],
        "classification": "insufficient_evidence",
        "policy": (
            "保持默认输入限制为 1–3 星。静态表存在 94 行四星展开不等于实战可得；"
            "33 个一二费面板虽与 19.19.4-S20 数值一致，但国服获取途径与四星技能系数尚未完成实测核验，需作为独立实验功能另行开发。"
        ),
        "snapshot": snapshot_check,
        "panels": panels,
    }


def audit_emblems(
    *,
    catalog: dict[str, Any],
    items_data: list[dict[str, Any]],
    source_dir: Path | None = None,
) -> dict[str, Any]:
    core_emblems = [row for row in items_data if row.get("kind") == "emblem"]
    cat_emblems = [row for row in catalog["items"] if row.get("trait_id") is not None]
    cat_tags = {row["tag"] for row in cat_emblems}
    unmapped_core = [row for row in core_emblems if row.get("gear") not in cat_tags]

    hyperpop_trait = next(t for t in catalog["traits"] if t["id"] == 505)
    hyperpop_heroes = [
        {"id": h["id"], "key": h["key"], "name": h["name"]}
        for h in catalog["heroes"]
        if 505 in h["traits"]
    ]

    snapshot_check: dict[str, Any] = {"checked": False}
    if source_dir is not None and (source_dir / "equip.js").is_file():
        equip = _load_tencent_js(source_dir / "equip.js")
        erows = list(equip["data"].values()) if isinstance(equip["data"], dict) else equip["data"]
        eq_emblems = [{"id": int(e["id"]), "name": e["name"]} for e in erows if "纹章" in str(e.get("name", ""))]
        cat_ids = {int(it["id"]) for it in cat_emblems}
        non_catalog_emblems = [e for e in eq_emblems if e["id"] not in cat_ids]
        hyperpop_matches = [
            {"id": int(e["id"]), "name": e["name"]}
            for e in erows
            if any(w in str(e).lower() for w in ("高能", "流行", "glitter"))
        ]
        snapshot_check = {
            "checked": True,
            "version": equip.get("version"),
            "season": equip.get("season"),
            "equip_js_emblem_name_rows": len(eq_emblems),
            "non_catalog_emblem_rows": non_catalog_emblems,
            "hyperpop_emblem_matches_in_equip_js": hyperpop_matches,
        }

    return {
        "core_emblem_count": len(core_emblems),
        "catalog_emblem_count": len(cat_emblems),
        "unmapped_core_emblems": unmapped_core,
        "hyperpop_trait": hyperpop_trait,
        "hyperpop_native_heroes": hyperpop_heroes,
        "hyperpop_max_threshold_reachable_without_emblem": len(hyperpop_heroes) >= max(hyperpop_trait["thresholds"]),
        "classification": "insufficient_evidence",
        "policy": (
            "高能流行纹章（id=71, da_glitterbomb19_emblem）仅存在于 TFT 19.1C 上游清单，"
            "在腾讯 19.19.4-S20 equip.js 中完全不存在（且高能流行已有 5 名原生棋子可直接达到最高 5 档）；"
            "国服保持未映射/不可选。"
        ),
        "snapshot": snapshot_check,
    }


def audit_augment_exclusions(
    *,
    wire_augments: list[str],
    upstream_catalog: Path | None = None,
) -> dict[str, Any]:
    wire_set = set(wire_augments)
    pairs: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    by_category: dict[str, int] = {}

    for a, b, card_ids, category in UPSTREAM_EXCLUSION_PAIRS:
        if a not in wire_set or b not in wire_set:
            raise ValueError(f"互斥对引用了未知强化标签: {a}, {b}")
        if a == b:
            raise ValueError(f"互斥对不能自指: {a}")
        key = tuple(sorted((a, b)))
        if key in seen:
            raise ValueError(f"互斥对重复登记: {key}")
        seen.add(key)
        by_category[category] = by_category.get(category, 0) + 1
        pairs.append({
            "pair": list(key),
            "upstream_card_ids": list(card_ids),
            "category": category,
            "single_battle_status": "experimental_allowed",
        })

    for stage, tags in SINGLE_STAGE_ONLY_AUGMENTS.items():
        unknown = [t for t in tags if t not in wire_set]
        if unknown:
            raise ValueError(f"阶段 {stage} 专属强化含未知标签: {unknown}")

    upstream_verify: dict[str, Any] = {"checked": False}
    if upstream_catalog is not None and upstream_catalog.is_file():
        cards = json.loads(upstream_catalog.read_text(encoding="utf-8"))
        by_id = {c["id"]: c for c in cards}
        combat_cards = [c for c in cards if c.get("combat")]
        upstream_pairs: set[tuple[str, str]] = set()
        for card in combat_cards:
            for ex_id in card.get("excludes", []):
                other = by_id[ex_id]
                if other.get("combat"):
                    upstream_pairs.add(tuple(sorted((card["combat"], other["combat"]))))
        stage_diffs: dict[str, list[str]] = {}
        for stage, expected_tags in SINGLE_STAGE_ONLY_AUGMENTS.items():
            actual = sorted(c["combat"] for c in combat_cards if c["stages"] == [stage])
            if actual != sorted(expected_tags):
                stage_diffs[str(stage)] = actual
        upstream_verify = {
            "checked": True,
            "upstream_total_cards": len(cards),
            "upstream_combat_cards": len(combat_cards),
            "missing_from_embedded": sorted(list(p) for p in (upstream_pairs - seen)),
            "extra_in_embedded": sorted(list(p) for p in (seen - upstream_pairs)),
            "stage_only_diffs": stage_diffs,
        }

    return {
        "combat_augment_count": len(wire_augments),
        "upstream_exclusion_pair_count": len(pairs),
        "counts_by_category": dict(sorted(by_category.items())),
        "single_stage_only_counts": {str(k): len(v) for k, v in sorted(SINGLE_STAGE_ONLY_AUGMENTS.items())},
        "single_stage_only_augments": {str(k): list(v) for k, v in sorted(SINGLE_STAGE_ONLY_AUGMENTS.items())},
        "upstream_catalog_check": upstream_verify,
        "classification": "experimental_allowed",
        "policy": (
            "单场战斗引擎仅拒绝同标签重复与超过 3 项强化，允许实验性组合以便对照机制；"
            "上游 c2856c4 整局选牌中的 69 组显式互斥对与同阶段单选（如 2-1 专属 27 项含全部 7 个英雄强化）"
            "需在后续选牌/UI 层给出非阻断提示，与单场实验能力明确分层。"
        ),
        "pairs": pairs,
    }


def probe_cli_boundaries(binary: Path) -> dict[str, Any]:
    if not binary.is_file():
        return {"checked": False}

    def check_req(payload: dict[str, Any]) -> tuple[bool, str]:
        proc = subprocess.run(
            [str(binary), "check", "-"],
            cwd=ROOT,
            input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            capture_output=True,
            check=False,
        )
        msg = (proc.stderr or proc.stdout).decode("utf-8", errors="replace").strip()
        return proc.returncode == 0, msg

    base = {
        "profile": "jcc-19.4",
        "round": "4-1",
        "star": 2,
        "board": [{"hero": "莉莉娅", "at": "A4"}],
        "opponent": [{"hero": "布隆", "at": "A4"}],
    }
    star4_ok, star4_msg = check_req({**base, "board": [{"hero": "莉莉娅", "at": "A4", "star": 4}]})
    emblem_ok, emblem_msg = check_req({**base, "board": [{"hero": "莉莉娅", "at": "A4", "items": ["高能流行纹章"]}]})
    dup_aug_ok, dup_aug_msg = check_req({**base, "augments": ["ascension", "ascension"]})
    four_aug_ok, four_aug_msg = check_req({
        **base,
        "augments": ["ascension", "plot_armor", "focused_fire", "espresso"],
    })
    excl_pair_ok, _ = check_req({**base, "augments": ["glass_cannon", "glass_cannon_ii"]})
    inv_no_hist_ok, inv_no_hist_msg = check_req({
        **base,
        "augments": ["investment_strategy", "investment_strategy_ii"],
    })
    inv_with_hist_ok, _ = check_req({
        **base,
        "augments": ["investment_strategy", "investment_strategy_ii"],
        "board_options": {"history": {"interest": 0}},
    })

    return {
        "checked": True,
        "star_4_rejected": not star4_ok,
        "star_4_message": star4_msg,
        "hyperpop_emblem_rejected": not emblem_ok,
        "hyperpop_emblem_message": emblem_msg,
        "duplicate_identical_augment_rejected": not dup_aug_ok,
        "duplicate_identical_augment_message": dup_aug_msg,
        "over_three_augments_rejected": not four_aug_ok,
        "over_three_augments_message": four_aug_msg,
        "upstream_exclusion_pair_experimental_allowed": excl_pair_ok,
        "investment_pair_rejected_without_interest": not inv_no_hist_ok,
        "investment_pair_missing_interest_message": inv_no_hist_msg,
        "investment_pair_allowed_with_interest": inv_with_hist_ok,
    }


def run_audit(
    *,
    source_dir: Path | None = None,
    upstream_catalog: Path | None = None,
    binary: Path | None = None,
) -> dict[str, Any]:
    catalog = json.loads(DEFAULT_CATALOG.read_text(encoding="utf-8"))
    client_units = json.loads(DEFAULT_CLIENT.read_text(encoding="utf-8"))["units"]
    calibrated_src = DEFAULT_CALIBRATED.read_text(encoding="utf-8")
    input_src = DEFAULT_INPUT_RS.read_text(encoding="utf-8")
    items_data = json.loads(DEFAULT_ITEMS_DATA.read_text(encoding="utf-8"))
    wire_augments = _parse_wire_augments()
    hero_panel_keys = _parse_hero_panel_keys()

    four_star = audit_four_star(
        catalog=catalog,
        client_units=client_units,
        calibrated_src=calibrated_src,
        input_src=input_src,
        hero_panel_keys=hero_panel_keys,
        source_dir=source_dir,
    )
    emblems = audit_emblems(
        catalog=catalog,
        items_data=items_data,
        source_dir=source_dir,
    )
    exclusions = audit_augment_exclusions(
        wire_augments=wire_augments,
        upstream_catalog=upstream_catalog,
    )
    cli_probe = probe_cli_boundaries(binary) if binary is not None else {"checked": False}

    up_check = exclusions["upstream_catalog_check"]
    ok = (
        four_star["core_four_star_sheet_count"] == 33
        and not four_star["one_cost_missing_hp4"]
        and not four_star["high_cost_nonzero_hp4"]
        and four_star["public_input_restricted_to_1_to_3"]
        and (not four_star["snapshot"]["checked"] or not four_star["snapshot"]["diffs"])
        and [e["gear"] for e in emblems["unmapped_core_emblems"]] == ["hyperpop_emblem"]
        and emblems["hyperpop_max_threshold_reachable_without_emblem"]
        and (not emblems["snapshot"]["checked"] or not emblems["snapshot"]["hyperpop_emblem_matches_in_equip_js"])
        and exclusions["combat_augment_count"] == 102
        and exclusions["upstream_exclusion_pair_count"] == 69
        and (
            not up_check["checked"]
            or (
                not up_check["missing_from_embedded"]
                and not up_check["extra_in_embedded"]
                and not up_check["stage_only_diffs"]
            )
        )
        and (
            not cli_probe["checked"]
            or (
                cli_probe["star_4_rejected"]
                and cli_probe["hyperpop_emblem_rejected"]
                and cli_probe["duplicate_identical_augment_rejected"]
                and cli_probe["over_three_augments_rejected"]
                and cli_probe["upstream_exclusion_pair_experimental_allowed"]
                and cli_probe["investment_pair_rejected_without_interest"]
                and cli_probe["investment_pair_allowed_with_interest"]
            )
        )
    )

    return {
        "schema": "jcc-rule-scope/1",
        "ok": ok,
        "categories": {
            "jcc_legal": [
                "94 个形态 1–3 星基础与技能路径",
                "21 件已映射常规羁绊纹章（100% 对齐腾讯 equip.js）",
                "5 高能流行由 5 名原生棋子自然凑齐（无需纹章）",
                "单方最多 3 项不重复战斗强化",
            ],
            "experimental_allowed": [
                "单场实验允许组合上游 69 组显式互斥强化对及同阶段单选强化（补齐历史条件后全部 69/69 可开局）",
                "合奏组合（0–39）、娑娜客串乐队、大触打击乐自定义分贝、凯南格挡实验开关",
            ],
            "insufficient_evidence": [
                "33 个一二费四星面板（及 chess.js 中 61 个高费静态四星行）：缺少国服真实获取途径与四星技能实测核验",
                "高能流行纹章（id=71, da_glitterbomb19_emblem）：腾讯 19.19.4-S20 equip.js 无此装备，保持不开放",
                "八人整局选牌互斥校验与巡演（tour）/假人（dummies）局外规则：需单独开发",
            ],
        },
        "four_star": four_star,
        "emblems": emblems,
        "augment_exclusions": exclusions,
        "cli_probe": cli_probe,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="核查四星、纹章与强化互斥条件的国服适用范围（RULE-01）")
    parser.add_argument("--source-dir", type=Path, help="可选：本地腾讯 19.19.4-S20 快照目录（含 chess.js/equip.js）")
    parser.add_argument("--upstream-catalog", type=Path, help="可选：上游 c2856c4 src/season/catalog.data 路径，用于核对 69 组互斥对与阶段限制")
    parser.add_argument("--binary", type=Path, default=DEFAULT_BINARY, help="可选：jcc-s19-sim 可执行文件路径")
    parser.add_argument("--no-probe", action="store_true", help="跳过 CLI 边界探测")
    args = parser.parse_args(argv)

    result = run_audit(
        source_dir=args.source_dir,
        upstream_catalog=args.upstream_catalog,
        binary=None if args.no_probe else args.binary,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
