import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { IconCatalog } from '../web/icon-catalog.mjs';
import { LocalIcons } from '../web/icons.mjs';
import { AUGMENT_LABELS_ZH } from '../web/labels_zh.js';

const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url)));
const match = LocalIcons.matcher(IconCatalog);
const ids = (name) => match.lookup(name).map((m) => m.key);
const file = (name, content = name) => Object.assign(new Blob([content]), { name });
const mock = async (f) => ({ canvas: await f.text(), uri: f.name });

test('viewer indices stay separate from JCC ids, translated names and ungrouped traits', () => {
  for (const kind of ['hero', 'item', 'trait', 'augment']) {
    const src =
      kind === 'augment'
        ? Object.keys(AUGMENT_LABELS_ZH)
        : catalog[kind === 'hero' ? 'heroes' : kind + 's'].map((row) => row.id);
    assert.deepEqual(
      IconCatalog[kind].map((row) => row[0]),
      src
    );
    for (const [id, number, label, stem] of IconCatalog[kind]) {
      assert(label);
      assert.deepEqual(ids(kind + '/' + id + '.jpeg'), [kind + '/' + id]);
      if (number != null) assert.deepEqual(ids(kind + '/' + number + '.png'), [kind + '/' + id]);
      if (stem) assert(ids(stem.toLowerCase() + '.WeBp').includes(kind + '/' + id), stem);
    }
  }
  for (const h of catalog.heroes)
    assert.deepEqual(ids('project/viewer/portraits/' + h.key + '.png'), ['hero/' + h.id]);
  assert.equal(IconCatalog.item.filter((r) => r[3]).length, 137);
  assert.equal(IconCatalog.trait.filter((r) => r[3]).length, 27);
  assert.deepEqual(ids('tft-item/1.png'), ['item/1002']);
  assert.deepEqual(ids('1.png'), ['hero/1551']);
  assert.deepEqual(ids('tft-augment/DA_CritQuintessence.png'), [
    'augment/crit_rune',
    'augment/crit_rune_plus',
  ]);
});

test('ambiguous names, unrelated images, dotfiles and path traversal cannot choose a hero', () => {
  assert.deepEqual(ids('71.png'), ['hero/5550']);
  assert.deepEqual(ids('72.png'), ['hero/5551']);
  assert.deepEqual(ids('DA_Akali_TrueDamage19.png'), ['hero/5551']);
  assert.deepEqual(ids('吉格斯.jpg'), ['hero/1563']);
  assert.deepEqual(ids('tft-champion/Kennen.WEBP'), ['hero/1554']);
  for (const name of [
    '阿卡丽.png',
    'Akali.png',
    './0.png',
    '../portraits/0.png',
    '__MACOSX/viewer/portraits/0.png',
    '/portraits/0.png',
    'a/docs/0.png',
    'portraits/0.gif',
    'DA_Kennen19.svg',
    'tft-item/Kennen.jpg',
    'project/portraits/94.png',
    'tft-augment/0.png',
  ])
    assert.deepEqual(ids(name), [], name);
});

test('merge in stable priority order. A bad override cannot discard a valid previous image', async () => {
  const source = [file('Kennen.png'), file('DA_Kennen19.png'), file('4.png'), file('1554.jpg')];
  for (const list of [source, source.slice().reverse()]) {
    const lib = LocalIcons.create(IconCatalog, mock);
    await lib.add(list);
    assert.equal(lib.canvas('hero', 1554), '1554.jpg');
    const stats = await lib.add([file('1554.png', ''), file('empty.svg'), file('test.jpg')]);
    assert.deepEqual(stats, { loaded: 0, invalid: 1, matched: 1, ignored: 2 });
    assert.equal(lib.canvas('hero', 1554), '1554.jpg');
    await lib.add([file('tft-augment/DA_CritQuintessence.png'), file('crit_rune_plus.png')]);
    assert.notEqual(lib.canvas('augment', 'crit_rune'), lib.canvas('augment', 'crit_rune_plus'));
    assert.deepEqual(lib.counts(), { hero: 1, item: 0, trait: 0, augment: 2 });
    lib.clear();
    assert.equal(lib.entries.size, 0);
    assert.equal(lib.uri('hero', 1554), undefined);
  }
});

test('reject markup and malformed or oversized image headers before rendering', async () => {
  const lib = LocalIcons.create(IconCatalog);
  const big = Buffer.alloc(32);
  big.write('\x89PNG\r\n\x1a\n', 0, 'latin1');
  big.writeUInt32BE(12000, 16);
  assert.deepEqual(
    await lib.add([file('4.png', '<svg onload="x"/>'), file('5.png', big), file('6.jpg', 'bad')]),
    {
      matched: 3,
      loaded: 0,
      invalid: 3,
      ignored: 0,
    }
  );
});

// Produce minimal ZIP records in memory. No third-party fixture required.
function archive(entries) {
  const items = [],
    dir = [];
  let pos = 0;
  for (const [name, value, method = 0, declared] of entries) {
    const path = Buffer.from(name),
      data = Buffer.from(value);
    const bytes = method === 8 ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30),
      entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    entry.writeUInt32LE(0x02014b50);
    for (const [header, offset] of [
      [local, 0],
      [entry, 2],
    ]) {
      header.writeUInt16LE(method, 8 + offset);
      header.writeUInt32LE(bytes.length, 18 + offset);
      header.writeUInt32LE(declared ?? data.length, 22 + offset);
      header.writeUInt16LE(path.length, 26 + offset);
    }
    entry.writeUInt32LE(pos, 42);
    items.push(local, path, bytes);
    pos += local.length + path.length + bytes.length;
    dir.push(entry, path);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(dir).length, 12);
  end.writeUInt32LE(pos, 16);
  return file('project.zip', Buffer.concat([...items, ...dir, end]));
}
test('ZIP reads only matched, bounded PNG/JPEG/WebP entries. Broken overrides can fall back', async () => {
  const lib = LocalIcons.create(IconCatalog, mock);
  const sample = archive([
    ['repo/viewer/portraits/4.png', 'a', 0],
    ['repo/viewer/portraits/72.png', 'b', 8],
    ['repo/tft-augment/DA_CritQuintessence.png', 'c', 8],
    ['repo/README.md', 'not an image', 0],
    ['repo/viewer/portraits/1554.jpg', 'invalid', 99],
    ['../portraits/5.png', 'not local', 0],
    ['repo/viewer/portraits/6.png', 'wrong expanded length', 8, 1],
    ['repo/viewer/portraits/7.png', 'bogus', 0, 14 * 1024 * 1024],
  ]);
  const result = await lib.add([sample]);
  assert.deepEqual(result, { matched: 6, loaded: 4, invalid: 3, ignored: 2 });
  assert.equal(lib.canvas('hero', 1554), 'a');
  assert.equal(lib.canvas('hero', 5551), 'b');
  assert.equal(lib.canvas('augment', 'crit_rune'), 'c');
  await assert.rejects(lib.add([file('bad.zip', 'invalid directory'.repeat(8))]), /压缩包/);
  assert.equal(lib.entries.size, 4);
});

test('bundled portraits load as defaults, allow user overrides, and restore cleanly on clear', async () => {
  const lib = LocalIcons.create(IconCatalog, mock);
  const bundled = catalog.heroes.map((h) => [
    h.id,
    'data:image/png;base64,iVBORw0KGgo=' + h.key,
  ]);
  await lib.loadBundled(bundled);
  assert.equal(lib.counts().hero, 94);
  assert.equal(lib.total(), 94);
  assert.equal(lib.entries.size, 0);
  assert.equal(lib.uri('hero', 5550), 'data:image/png;base64,iVBORw0KGgo=71');
  assert.equal(lib.uri('hero', 5551), 'data:image/png;base64,iVBORw0KGgo=72');

  // User override takes precedence over bundled default, and clear restores bundled default.
  await lib.add([file('5550.png', 'custom-akali')]);
  assert.equal(lib.uri('hero', 5550), '5550.png');
  assert.equal(lib.uri('hero', 5551), 'data:image/png;base64,iVBORw0KGgo=72');
  assert.equal(lib.total(), 94);
  lib.clear();
  assert.equal(lib.entries.size, 0);
  assert.equal(lib.uri('hero', 5550), 'data:image/png;base64,iVBORw0KGgo=71');
  assert.equal(lib.counts().hero, 94);
});
