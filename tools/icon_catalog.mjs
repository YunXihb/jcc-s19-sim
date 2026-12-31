// Offline generator. Reads only metadata from the pinned viewer checkout.
// Never accesses the portraits directory or any image files.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { AUGMENT_LABELS_ZH } from '../web/labels_zh.js';

const revision = 'c2856c45a23456cce6ed61591aa67625d52704ae';
const target = new URL('../web/icon-catalog.mjs', import.meta.url);
export function iconCatalog(repo) {
  // Read from the source revision itself, even if the working tree has edits.
  const read = (file) =>
    JSON.parse(
      execFileSync('git', ['--no-lazy-fetch', '-C', repo, 'show', revision + ':' + file + '.data'], {
        encoding: 'utf8',
      })
    );
  const units = read('viewer/units'),
    items = read('viewer/items'),
    traits = read('viewer/traits'),
    cards = read('viewer/augments');
  const inventory = read('src/season/items'),
    season = read('src/season/catalog');
  const local = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url)));
  deepStrictEqual([units.length, items.length, traits.length, cards.length], [94, 174, 27, 350]);
  const stem = ([, , file]) => file.replace(/\.png$/i, '');
  const pairs = (rows, field) => new Map(rows.filter((r) => r[field]).map((r) => [r[field], r.id]));
  const gear = pairs(inventory, 'gear'),
    augments = pairs(season, 'combat');
  const index = {
    hero: local.heroes.map(({ id, key, name }) => {
      const [en, label] = units[key];
      equal(label.split(' · ')[0], name);
      return [id, key, label, stem(units[key]), en];
    }),
    item: local.items.map(({ id, tag, name }) => {
      const i = gear.get(tag);
      ok(i, tag);
      return [id, i, name, stem(items[i - 1]), tag];
    }),
    trait: local.traits.map(({ id, name, group }) => {
      if (group != null) equal(traits[group][1], name);
      return [id, group ?? null, name, group == null ? '' : stem(traits[group])];
    }),
    augment: Object.entries(AUGMENT_LABELS_ZH).map(([tag, name]) => {
      const i = augments.get(tag);
      ok(i, tag);
      return [tag, i, name, stem(cards[i - 1]), season[i - 1].key];
    }),
  };
  for (const rows of Object.values(index)) equal(new Set(rows.map((r) => r[0])).size, rows.length);
  return [
    '// Generated with tools/icon_catalog.mjs from HayatoKanee/tft-s19-sim (' + revision + ').',
    '// Upstream viewer/NOTICE.md applies. Metadata only, no images or image URLs.',
    '// [local key, viewer index or null, label, filename stem, optional alias]',
    'export const IconCatalog = {',
    ...Object.entries(index).map(
      ([kind, rows]) =>
        '  ' + kind + ': [\n' + rows.map((row) => '    ' + JSON.stringify(row) + ',').join('\n') + '\n  ],'
    ),
    '};',
    '',
  ].join('\n');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = args.find((a) => a !== '--check') || 'out/resources/tft-s19-sim';
  const src = iconCatalog(root);
  if (args.includes('--check'))
    equal(readFileSync(target, 'utf8') === src, true, '图标索引与上游元数据不一致');
  else writeFileSync(target, src);
  console.log('图标索引已核对', revision);
}
