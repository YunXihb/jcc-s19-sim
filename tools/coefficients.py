"""Extract the reviewed scalar and ranked coefficients in the pinned JCC profile.

No tooltip or art is redistributed. Only the numeric operands and the
provenance needed to review their use in the model are stored.
"""
import re


def _number(text, pattern):
    found = set(re.findall(pattern, text))
    if len(found) != 1:
        raise ValueError(f"expected one distinct value for {pattern}: {sorted(found)}")
    return int(found.pop())


def _card(cards, ids, key, star=1):
    return cards[str(10000 * star + ids[key])]


def ranked(cards, ids, key, part):
    texts = {_card(cards, ids, key, star)["skillBriefValue"] for star in (1, 2, 3)}
    if len(texts) != 1:
        raise ValueError(f"inconsistent skill ranks for key {key}")
    values = texts.pop().split("|")[part].strip().split("/")
    if len(values) != 3:
        raise ValueError(f"expected exactly three ranks for key {key}, operand {part}")
    return [int(v) for v in values]


def coefficients(cards, ids, traits, gear):
    result = {}
    # Keep both readings. The scalar from skillBriefValue is the default,
    # while the per-star expanded text is an explicitly opt-in experiment.
    result["kennen_block_ap"] = ranked(cards, ids, 4, 0)
    result["kennen_block_base"] = int(_card(cards, ids, 4)["skillBriefValue"].split("|")[2])
    result["kennen_expanded_base"] = []
    for star in (1, 2, 3):
        row = _card(cards, ids, 4, star)
        found = re.search(r"伤害减免：([0-9]+) = (\d+) \+ (\d+)\(【法术加成】\)", row["skillValueDesc"])
        if not found:
            raise ValueError(f"review Kennen block formula at star {star}")
        total, base, ap = map(int, found.groups())
        if (base + ap != total or ap != result["kennen_block_ap"][star - 1]
                or total != _number(row["skillDesc"], r"伤害降低(\d+)")):
            raise ValueError(f"inconsistent Kennen block operands at star {star}")
        result["kennen_expanded_base"].append(base)
    for name, key, part in [
        ("neeko_ribbon", 7, 0), ("ziggs_passive", 13, 0), ("ashe_arrow", 16, 1),
        ("camille_ad", 17, 2), ("ezreal_ad", 18, 1), ("ezreal_ap", 18, 0),
        ("jax_edm", 21, 1), ("seraphine_main", 31, 0), ("seraphine_note", 31, 1),
        ("tristana_bomb", 32, 1), ("briar_slash", 36, 2), ("syndra_secondary", 46, 1),
        ("alune_shared", 51, 1), ("jinx_ad", 56, 2), ("shyvana_dragon_hp", 61, 0),
        ("aphelios_ad", 73, 2), ("mundo_flat", 74, 1), ("mordekaiser_main", 79, 1),
        ("mordekaiser_other", 79, 2), ("nidalee_cat", 80, 3), ("nidalee_heal", 80, 0),
        ("nidalee_spear", 80, 1), ("pyke_main", 82, 1), ("pyke_other", 82, 2),
        ("tf_card", 86, 0), ("baron_minion_hit", 90, 2), ("smeech_circle", 92, 1),
        ("smeech_strikes", 92, 2),
    ]:
        result[name] = ranked(cards, ids, key, part)

    for name, key, field, pattern, single in [
        ("ekko_rewind_pct", 38, "skillDesc", r"(\d+)%所受伤害", True),
        ("evelynn_pen", 39, "skillDesc", r"无视敌人的(\d+)%魔法抗性", True),
        ("yone_magic_pen", 67, "skillDesc", r"无视(\d+)%魔法抗性", True),
        ("yuumi_burst_pct", 69, "skillDesc", r"(\d+)%的总堆叠", True),
        ("mundo_pct", 74, "skillValueDesc", r"治疗：\d+=(\d+)%【生命上限】", False),
        ("nidalee_gain", 80, "skillDesc", r"每次猛扑的伤害提升(\d+)%", False),
        ("rakan_feathers", 91, "skillDesc", r"猛掷(\d+)根羽毛", False),
        ("vi_punches", 87, "skillDesc", r"猛击当前目标(\d+)次", False),
    ]:
        values = [_number(_card(cards, ids, key, star)[field], pattern) for star in (1, 2, 3)]
        if single and len(set(values)) > 1:
            raise ValueError(f"rank-dependent coefficient {name}")
        result[name] = values[0] if single else values
    # The flat heal is not marked as AP-scaled. In the very same spell
    # the damage component explicitly is. A change requires a formula review.
    for star in (1, 2, 3):
        entry = _card(cards, ids, 74, star)["skillValueDesc"].split("|")
        if len(entry) != 3 or "【法术加成】" in entry[1] or "【法术加成】" not in entry[2]:
            raise ValueError(f"review Mundo healing and damage scaling at star {star}")
        flat = _number(entry[1], r"【生命上限】\+(\d+) ")
        if flat != result["mundo_flat"][star - 1]:
            raise ValueError(f"inconsistent Mundo healing operand at star {star}")
    result["tristana_final_pct"] = _number(_card(cards, ids, 32)["skillValueDesc"], r"最终伤害：\d+=\d+的(\d+)%")
    for name, key, pattern in [
        ("bodyguard_six_personal", 353, r"\(6\)获得(\d+)【护甲】"),
        ("ensemble_five_bonus", 355, r"\(5\)(\d+)%【物理加成】"),
        ("hitmaker_four_ad", 358, r"\(4\).*?，(\d+)%【物理加成】"),
        ("swiftstriker_five_stack", 363, r"\(5\)每层(\d+)%"),
        ("heartsteel_seven_extra", 504, r"额外获得(\d+)%已激活"),
        ("kda_shield_pct", 507, r"(\d+)%【生命上限】护盾值"),
        ("disco_cast_number", 518, r"施放(\d+)次之后"),
        ("garen_synth_pct", 532, r"获得的(\d+)%【生命上限】"),
        ("jazz_member_extra", 506, r"额外获得(\d+)%该加成"),
    ]:
        result[name] = _number(traits[key]["desc2"], pattern)

    rows = re.findall(r"\((\d+)\)(\d+)%【法术加成】，【法师】获得(\d+)%", traits[352]["desc2"])
    if [n for n, _, _ in rows] != ["2", "4", "6"]:
        raise ValueError("arcanist breakpoints changed")
    result["arcanist_team"] = [int(a) for _, a, _ in rows]
    result["arcanist_member"] = [int(a) for _, _, a in rows]

    for name, key, pattern in [
        ("adaptive_tank", 2024, r"获得(\d+)护甲和魔抗"),
        ("adaptive_radiant_tank", 2078, r"获得(\d+)护甲和魔抗"),
        ("dragon_claw_hp_pct", 2031, r"获得(\d+)%最大生命值"),
        ("randuins_aura", 6020, r"(\d+)(?:护甲|魔法抗性)"),
        ("gambler_drop_pct", 6065, r"每次攻击有(\d+)%几率"),
        ("forbidden_idol_pct", 6076, r"(\d+)%的护盾值"),
        ("blighting_jewel_shred", 6083, r"魔抗削减(\d+)"),
        ("lich_bane_base", 6086, r"造成(\d+)额外魔法伤害"),
        ("aegis_of_dawn_heal_pct", 6092, r"携带者(\d+)%护甲值"),
        ("horn_extra_mana", 9481, r"额外消耗(\d+)法力值"),
    ]:
        result[name] = _number(gear[str(key)]["desc"], pattern)
    return result
