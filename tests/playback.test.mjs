import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/playback.js', import.meta.url), 'utf8');
const first = { actor: 0, side: 'board', id: 100, at: 'A1', items: [200] };
const second = { actor: 1, side: 'board', id: 100, at: 'B1', items: [201] };
const original = [first, second];
const exchanged = [{ ...first, at: second.at }, { ...second, at: first.at }];

function harness() {
  const sandbox = vm.createContext({
    actions: {}, changes: {}, inputs: {},
    modal: { open: false, addEventListener() {} }, scan: {},
    document: { addEventListener() {} },
    state: { page: 'edit', cell: 0 },
    tiles: [{ side: 'board', at: 'A1' }],
    task: (fn) => fn(),
    api: async (_, opening) => ({
      opening, scores: opening.board, summons: [],
      replay: { frames: [], casts: [], movements: [], attacks: [], stuns: [], hits: [] },
    }),
    allUnits: ({ board, opponent }) => [...board, ...opponent],
    resetTimeline() {}, renderPage() {},
  });
  vm.runInContext(source, sandbox);
  // Don't advance a clock in a unit test. Exercise actual loadReplay and indexReport.
  vm.runInContext('pause = () => {}', sandbox);
  return async (board, unit, layout) => {
    sandbox.request = { board, opponent: [] };
    sandbox.unit = unit;
    sandbox.context = { layout };
    await vm.runInContext('loadReplay(request, "test", false, context, { unit, frame: 0 })', sandbox);
    return vm.runInContext('player.focus', sandbox);
  };
}

test('layout comparison preserves the equipped instance through a swap in both directions', async () => {
  const load = harness();
  assert.equal(await load(exchanged, first, true), 0);
  assert.equal(await load(original, exchanged[0], true), 0);
  assert.equal(await load(exchanged, second, true), 1);
  assert.equal(await load(original, exchanged[1], true), 1);
});

test('independently edited comparisons retain old-cell priority and existing fallbacks', async () => {
  const load = harness();
  assert.equal(await load(exchanged, first, false), 1);
  assert.equal(await load([{ ...second, at: 'C1' }], first, false), 1);
  assert.equal(await load([{ ...second, id: 999, at: 'A1' }], first, true), 1);
});
