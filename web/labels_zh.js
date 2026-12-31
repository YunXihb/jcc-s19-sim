// Chinese display labels for all 102 combat augments, dual Akali disambiguation,
// and special traits without direct base-hero holders (UI-01). Pure presentation layer:
// never alters request payloads, hero/trait IDs, wire tags, or RNG seeds.

export const AUGMENT_LABELS_ZH = Object.freeze({
  arcane_viktory: '奥术凯旋',
  armed_and_generous: '武装馈赠',
  ascension: '飞升',
  axe_crescendo: '斧刃渐强',
  barons_lair: '男爵巢穴',
  battle_of_the_bands: '乐队争霸',
  belt_overflow: '腰带溢流',
  bite_marks: '噬咬印记',
  bodyguard_training: '保镖特训',
  boxing_lessons: '拳击课程',
  celestial_blessing: '星界赐福 I',
  celestial_blessing_ii: '星界赐福 II',
  celestial_blessing_iii: '星界赐福 III',
  comeback_story: '绝地翻盘',
  cooking_pot: '大锅炖煮',
  corrosion: '腐蚀',
  crit_rune: '暴击符文',
  crit_rune_plus: '暴击符文+',
  cry_me_a_river: '泪流成河',
  cursed_crown: '诅咒冠冕',
  cybernetic_implants: '源计划植入',
  cybernetic_uplink: '源计划上行链路',
  dancin_n_prancin: '翩翩起舞',
  deadlier_blades: '致命之刃',
  deadlier_caps: '致命法帽',
  deathbringer: '死亡使者',
  dig_on_this: '爵士狂热',
  double_trouble: '好事成双',
  early_learnings: '早学早用',
  electrocharge: '电火花 I',
  electrocharge_ii: '电火花 II',
  espresso: '浓缩咖啡',
  fighter_flight: '斗士突袭 I',
  fighter_flight_ii: '斗士突袭 II',
  find_your_center: '居中之道',
  flexible: '灵活变通',
  focused_fire: '集中火力',
  forever_burning_brighter: '永燃星火',
  fourcing: '四之力',
  gathering_storm: '风暴聚集',
  giant_and_mighty: '硕大无比',
  gilded_steel: '镀金钢铁',
  glass_cannon: '玻璃大炮 I',
  glass_cannon_ii: '玻璃大炮 II',
  group_hug: '温暖拥抱 I',
  group_hug_ii: '温暖拥抱 II',
  healing_orbs: '治疗法球 I',
  healing_orbs_ii: '治疗法球 II',
  heart_of_steel: '钢铁之心',
  hes_electric: '电光火石',
  hold_the_line: '坚守阵线',
  immortalized_in_theater: '剧场永生',
  infinity_protection: '无尽守护',
  investment_strategy: '投资策略 I',
  investment_strategy_ii: '投资策略 II',
  its_me_baby: '闪耀登场',
  jeweled_lotus: '珠光莲花 I',
  jeweled_lotus_ii: '珠光莲花 II',
  late_game_scaling: '后期发力',
  legion_of_threes: '三费军团',
  lifeguard_on_duty: '救生员值班',
  light_up_the_sky: '点亮夜空',
  mad_science: '疯狂科学',
  makeshift_armor: '应急护甲 I',
  makeshift_armor_ii: '应急护甲 II',
  management_track: '管理路线',
  management_track_plus: '管理路线+',
  no_scout_no_pivot: '不侦查不变阵',
  our_hearts_aligned: '心心相印',
  pain_into_passion: '化痛为爱',
  partial_ascension: '部分飞升',
  plot_armor: '主角光环',
  punch_line: '重拳出击',
  rare_collection: '珍稀收藏',
  rock_all_nite: '整夜摇滚',
  running_wild: '狂野奔腾',
  seraphims_staff: '炽天使之杖',
  small_squad: '精锐小队',
  solo_plate: '单人前排',
  soul_awakening: '灵魂觉醒',
  spirit_of_redemption: '救赎之灵',
  stakeholder_management: '聚光灯管理',
  stakeholder_management_plus: '聚光灯管理+',
  strange_duet: '奇异二重奏 I',
  strange_duet_ii: '奇异二重奏 II',
  strange_duet_iii: '奇异二重奏 III',
  submit_to_the_pit: '坠入深渊',
  sweet_treats: '甜蜜款待',
  sword_overflow: '大剑溢流',
  the_drop: '节奏骤降 I',
  the_drop_ii: '节奏骤降 II',
  the_golden_dragon: '黄金巨龙',
  tibbers_i_cant_see_the_stage: '提伯斯挡住舞台了',
  tons_of_stats: '成吨的属性 I',
  tons_of_stats_ii: '成吨的属性 II',
  twin_guardians: '双生守护',
  urf: '阿福的百宝袋',
  verticality: '羁绊纵深 I',
  verticality_ii: '羁绊纵深 II',
  verticality_iii: '羁绊纵深 III',
  wand_overflow: '法棒溢流',
  we_stick_together: '众志成城',
});

export const HERO_DISAMBIGUATION_ZH = Object.freeze({
  5550: Object.freeze({
    id: 5550,
    full: '阿卡丽 · K/DA',
    short: '阿卡丽·KDA',
    variant: 'K/DA',
  }),
  5551: Object.freeze({
    id: 5551,
    full: '阿卡丽 · 真实伤害',
    short: '阿卡丽·真伤',
    variant: '真实伤害',
  }),
});

export const SPECIAL_TRAIT_NOTES_ZH = Object.freeze({
  529: Object.freeze({
    id: 529,
    name: '明日新星',
    relatedHeroIds: [2567],
    relatedTraitId: 523,
    summary: '特殊进阶羁绊（无直接基础持有者）',
    note: '「明日新星」未直接挂在基础棋子形态上，属于萨勒芬妮（独立音乐人）进阶分支相关条目；基础棋子库按开局形态列出，不会直接筛出独立基础英雄。',
  }),
  530: Object.freeze({
    id: 530,
    name: '超级巨星',
    relatedHeroIds: [2567],
    relatedTraitId: 523,
    summary: '特殊进阶羁绊（无直接基础持有者）',
    note: '「超级巨星」未直接挂在基础棋子形态上，属于萨勒芬妮（独立音乐人）进阶分支相关条目；基础棋子库按开局形态列出，不会直接筛出独立基础英雄。',
  }),
});

export function formatAugmentLabel(tag) {
  const zh = AUGMENT_LABELS_ZH[tag];
  return zh ? `${zh} · ${tag}` : String(tag ?? '');
}

export function formatHeroLabel(heroOrId, heroMap, traitMap) {
  const id = typeof heroOrId === 'object' && heroOrId !== null ? heroOrId.id : Number(heroOrId);
  const special = HERO_DISAMBIGUATION_ZH[id];
  if (special) return special.full;
  const hero = typeof heroOrId === 'object' && heroOrId !== null ? heroOrId : heroMap?.get?.(id);
  if (!hero) return String(heroOrId ?? '');
  if (hero.name === '阿卡丽') {
    const primary = (hero.traits || []).find((tid) => tid >= 500);
    const traitName = traitMap?.get?.(primary)?.name;
    return traitName ? `${hero.name} · ${traitName}` : `${hero.name} · ${hero.id}`;
  }
  return hero.name;
}

export function formatBoardTokenLabel(memberOrId, heroMap, traitMap) {
  const id = typeof memberOrId === 'object' && memberOrId !== null ? memberOrId.id : Number(memberOrId);
  const special = HERO_DISAMBIGUATION_ZH[id];
  if (special) return special.short;
  if (typeof memberOrId === 'object' && memberOrId !== null && memberOrId.name) {
    return memberOrId.name;
  }
  return formatHeroLabel(memberOrId, heroMap, traitMap);
}

export function formatMemberLabel(member, heroMap, traitMap) {
  if (!member) return '';
  if (member.id != null) {
    const special = HERO_DISAMBIGUATION_ZH[Number(member.id)];
    if (special) return special.full;
    if (heroMap?.has?.(Number(member.id))) return formatHeroLabel(Number(member.id), heroMap, traitMap);
  }
  return member.name ?? '';
}

export function partitionTraitFilters(catalogTraits, catalogHeroes) {
  const counts = new Map();
  for (const h of catalogHeroes || []) {
    for (const tid of h.traits || []) {
      counts.set(tid, (counts.get(tid) || 0) + 1);
    }
  }
  const direct = [];
  const special = [];
  for (const t of catalogTraits || []) {
    if ((counts.get(t.id) || 0) > 0) direct.push(t);
    else special.push(t);
  }
  return { direct, special, counts };
}

export function specialTraitInfo(traitOrId, catalogHeroes, catalogTraits) {
  const id = typeof traitOrId === 'object' && traitOrId !== null ? Number(traitOrId.id) : Number(traitOrId);
  if (!Number.isFinite(id)) return null;
  const directCount = (catalogHeroes || []).filter((h) => (h.traits || []).includes(id)).length;
  if (directCount > 0) return null;
  const known = SPECIAL_TRAIT_NOTES_ZH[id];
  if (known) return known;
  const trait =
    typeof traitOrId === 'object' && traitOrId !== null
      ? traitOrId
      : (catalogTraits || []).find((t) => Number(t.id) === id);
  if (!trait) return null;
  return {
    id: trait.id,
    name: trait.name,
    relatedHeroIds: [],
    relatedTraitId: null,
    summary: '特殊羁绊（无直接基础持有者）',
    note: `「${trait.name}」未直接挂在基础棋子形态上，可能由局内进阶、变身、强化或纹章触发。`,
  };
}

export function matchingSpecialTraits(term, catalogTraits, catalogHeroes) {
  const needle = String(term ?? '').trim().toLowerCase();
  if (!needle) return [];
  const { special } = partitionTraitFilters(catalogTraits, catalogHeroes);
  return special
    .map((t) => specialTraitInfo(t, catalogHeroes, catalogTraits))
    .filter(
      (info) =>
        info &&
        [info.name, info.id, info.summary, info.note].join(' ').toLowerCase().includes(needle)
    );
}
