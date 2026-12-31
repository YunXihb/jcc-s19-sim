import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AUGMENT_LABELS_ZH,
  HERO_DISAMBIGUATION_ZH,
  formatAugmentLabel,
  formatBoardTokenLabel,
  formatHeroLabel,
  formatMemberLabel,
  matchingSpecialTraits,
  partitionTraitFilters,
  specialTraitInfo,
} from '../web/labels_zh.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = JSON.parse(readFileSync(join(root, 'data/catalog.json'), 'utf8'));
const heroMap = new Map(catalog.heroes.map((h) => [h.id, h]));
const traitMap = new Map(catalog.traits.map((t) => [t.id, t]));

function parseCoreWireAugments() {
  const enumSrc = readFileSync(join(root, 'crates/s19-core/src/study/augments.rs'), 'utf8');
  const choicesSrc = readFileSync(join(root, 'src/studio/augments.rs'), 'utf8');
  const variants = [...choicesSrc.matchAll(/^\s+([A-Z][A-Za-z0-9]+),$/gm)].map((m) => m[1]);
  const renames = new Map();
  let pending = null;
  let inEnum = false;
  for (const line of enumSrc.split('\n')) {
    if (line.includes('pub enum Augment')) {
      inEnum = true;
      continue;
    }
    if (inEnum && line.trim() === '}') break;
    if (!inEnum) continue;
    const rename = line.match(/rename\s*=\s*"([^"]+)"/);
    if (rename) {
      pending = rename[1];
      continue;
    }
    const variant = line.match(/^\s+([A-Z][A-Za-z0-9]+),/);
    if (variant) {
      if (pending) renames.set(variant[1], pending);
      pending = null;
    }
  }
  const toSnake = (name) => name.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase();
  return variants.map((v) => renames.get(v) || toSnake(v));
}

test('all 102 core combat augments have Chinese labels and preserve original English keys', () => {
  const wireTags = parseCoreWireAugments();
  assert.equal(wireTags.length, 102);

  const labelKeys = Object.keys(AUGMENT_LABELS_ZH);
  assert.equal(labelKeys.length, 102);
  assert.deepEqual([...labelKeys].sort(), [...wireTags].sort());

  for (const tag of wireTags) {
    const zh = AUGMENT_LABELS_ZH[tag];
    assert.ok(zh && /[\u4e00-\u9fff]/.test(zh), `missing Chinese label for ${tag}`);
    const formatted = formatAugmentLabel(tag);
    assert.equal(formatted, `${zh} · ${tag}`);
    assert.ok(formatted.includes(tag), `must retain original English key ${tag}`);
  }
  assert.equal(formatAugmentLabel('unknown_future_tag'), 'unknown_future_tag');
});

test('dual Akali 5550 and 5551 are unmistakably distinguished across all display helpers', () => {
  const kda = heroMap.get(5550);
  const td = heroMap.get(5551);
  assert.equal(kda.name, '阿卡丽');
  assert.equal(td.name, '阿卡丽');

  const fullKda = formatHeroLabel(5550, heroMap, traitMap);
  const fullTd = formatHeroLabel(5551, heroMap, traitMap);
  assert.notEqual(fullKda, fullTd);
  assert.equal(fullKda, '阿卡丽 · K/DA');
  assert.equal(fullTd, '阿卡丽 · 真实伤害');

  const tokenKda = formatBoardTokenLabel({ id: 5550, name: '阿卡丽' }, heroMap, traitMap);
  const tokenTd = formatBoardTokenLabel({ id: 5551, name: '阿卡丽' }, heroMap, traitMap);
  assert.notEqual(tokenKda, tokenTd);
  assert.equal(tokenKda, HERO_DISAMBIGUATION_ZH[5550].short);
  assert.equal(tokenTd, HERO_DISAMBIGUATION_ZH[5551].short);

  assert.equal(formatMemberLabel({ id: 5550, name: '阿卡丽', at: 'A4' }, heroMap, traitMap), '阿卡丽 · K/DA');
  assert.equal(formatMemberLabel({ id: 5551, name: '阿卡丽', at: 'A4' }, heroMap, traitMap), '阿卡丽 · 真实伤害');
  // Non-duplicate champions and summons keep their normal names.
  assert.equal(formatHeroLabel(1554, heroMap, traitMap), '凯南');
  assert.equal(formatMemberLabel({ name: '雕像', at: 'A1' }, heroMap, traitMap), '雕像');
});

test('traits with no direct base hero holders carry special notes and never dead-end search', () => {
  const { direct, special } = partitionTraitFilters(catalog.traits, catalog.heroes);
  assert.equal(direct.length + special.length, catalog.traits.length);
  assert.deepEqual(
    special.map((t) => t.id),
    [529, 530]
  );

  for (const id of [529, 530]) {
    const info = specialTraitInfo(id, catalog.heroes, catalog.traits);
    assert.ok(info, `expected special info for trait ${id}`);
    assert.ok(info.note.length > 10);
    assert.deepEqual(info.relatedHeroIds, [2567]);
    assert.equal(info.relatedTraitId, 523);
  }
  assert.equal(specialTraitInfo(507, catalog.heroes, catalog.traits), null);

  assert.deepEqual(
    matchingSpecialTraits('明日新星', catalog.traits, catalog.heroes).map((t) => t.id),
    [529]
  );
  assert.deepEqual(
    matchingSpecialTraits('超级巨星', catalog.traits, catalog.heroes).map((t) => t.id),
    [530]
  );
});

test('display label helpers never alter request payloads or same-seed numeric simulation outputs', (t) => {
  const binary = [
    join(root, 'target/release/jcc-s19-sim'),
    join(root, 'target/debug/jcc-s19-sim'),
  ].find((p) => existsSync(p));
  if (!binary) {
    t.skip('未找到 jcc-s19-sim 二进制，跳过同种子数值一致性检查');
    return;
  }
  const request = {
    profile: 'jcc-19.4',
    seed: 123,
    round: '4-1',
    star: 2,
    board: [
      { hero: 5550, at: 'A4', items: [] },
      { hero: 5551, at: 'A5', items: [] },
    ],
    opponent: [
      { hero: 1554, at: 'A4', items: [] },
      { hero: 4554, at: 'A5', items: [] },
    ],
    augments: ['ascension', 'glass_cannon_ii', 'tons_of_stats_ii'],
    opponent_augments: ['boxing_lessons', 'group_hug_ii'],
  };
  const beforeJson = JSON.stringify(request);
  // Exercise every display helper on the request contents.
  const labels = [
    ...request.board.map((u) => formatHeroLabel(u.hero, heroMap, traitMap)),
    ...request.augments.map((a) => formatAugmentLabel(a)),
  ];
  assert.equal(labels[0], '阿卡丽 · K/DA');
  assert.equal(labels[1], '阿卡丽 · 真实伤害');
  assert.equal(JSON.stringify(request), beforeJson);

  const run1 = execFileSync(binary, ['run', '-'], { input: beforeJson, encoding: 'utf8' });
  const run2 = execFileSync(binary, ['run', '-'], { input: JSON.stringify(request), encoding: 'utf8' });
  assert.equal(run1, run2);
  const parsed = JSON.parse(run1);
  assert.equal(parsed.opening.board[0].id, 5550);
  assert.equal(parsed.opening.board[1].id, 5551);
  assert.notEqual(parsed.opening.board[0].key, parsed.opening.board[1].key);
});
