// Offline adapter for the same first frame, tracking, local rereads and
// serialized observations as the workbench. No editor, storage or replay API.
import { readFileSync } from 'node:fs';
import { Vision } from '../web/vision.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { RoundData } from '../web/round-data.mjs';
import { openingColors } from '../web/opening-labels.mjs';

const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const heroes = new Set(catalog.heroes.map((h) => h.id));
const items = new Set(catalog.items.map((p) => p.id));
const tiles = Array.from({ length: 56 }, (_, cell) => {
  const row = Math.floor(cell / 7);
  const side = row > 3 ? 'board' : 'opponent';
  const at = 'DCBAABCD'[row] + (row > 3 ? 1 + (cell % 7) : 7 - (cell % 7));
  return { cell, at, side };
});

export async function extractRecording(frames, rounds, fps, read) {
  if (!(fps >= 1 && fps <= 4)) throw Error('轨迹采样率只支持每秒 1 到 4 次');
  const games = [];
  for (const [i, coarse] of rounds.entries()) {
    const bounds = await RoundGrid.refineBounds(frames, coarse, read);
    const r = bounds?.round ?? coarse;
    const aligned = await RoundGrid.alignedMotion(frames, bounds, rounds[i + 1]?.start, fps, read);
    if (!aligned?.first) {
      games.push({ r });
      continue;
    }
    const motion = await RoundGrid.refineMotion(aligned, tiles, Vision, read);
    const points = motion.first.bars.map((b) =>
      RoundGrid.suggestOpening(b, { ...b, items: [] }, Vision, openingColors, heroes, items)
    );
    const projected = RoundGrid.track(motion, points, tiles, Vision);
    games.push({ r, motion, points, projected, label: motion.first.stage });
  }
  return RoundData.recording(games, tiles);
}
