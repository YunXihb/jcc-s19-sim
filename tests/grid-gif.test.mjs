import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { GridGif } from '../web/grid-gif.mjs';

test('GIF timing keeps the original clock, last snapshot and sane delays for variable samples', () => {
  const frames = [0, 500, 8125, 8500, 27469].map((ms) => ({ ms }));
  for (const smooth of [true, false]) {
    const ticks = GridGif.schedule({ frames, duration: 27469 }, smooth);
    assert.equal(ticks[0].ms, 0);
    assert.equal(ticks.at(-1).ms, 27469);
    assert(ticks.some((t) => t.ms === 8125));
    assert(ticks.every((t) => t.delay >= 2));
    assert.equal(
      ticks.reduce((n, t) => n + t.delay, 0),
      2747
    );
    assert(smooth ? ticks.length > 220 : ticks.length === 5);
  }
});

test('GIF89a plays, loops and preserves a removed marker with delta frames and dictionary resets', (t) => {
  const w = 180,
    h = 160;
  const gif = GridGif.create(w, h);
  const pixels = new Uint8ClampedArray(w * h * 4);
  const color = (k, r, g, b) => pixels.set([r, g, b, 255], k * 4);
  for (let k = 0; k < w * h; k++) color(k, k % 251, ((k * 193) % 1013) % 256, ((k * 1131) % 2239) % 256);
  color(37, 255, 255, 255);
  gif.push(pixels, 10);
  gif.push(pixels, 5);
  color(37, 0, 0, 0);
  color(360, 0, 0, 0);
  gif.push(pixels, 15);
  const bytes = Buffer.from(gif.finish());
  assert.equal(bytes.subarray(0, 6).toString(), 'GIF89a');
  assert(bytes.includes('NETSCAPE2.0'));
  assert.equal(bytes.at(-1), 0x3b);
  const result = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      'pipe:0',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { input: bytes }
  );
  if (result.error?.code === 'ENOENT') return t.skip('no local FFmpeg');
  assert.equal(result.status, 0, String(result.stderr));
  assert.equal(String(result.stderr), '');
  const rgb = result.stdout;
  assert.equal(rgb.length, w * h * 3 * 2);
  assert(rgb[37 * 3] > 240);
  assert(rgb[(w * h + 37) * 3] < 30);
  assert.deepEqual(rgb.subarray(39 * 3, 40 * 3), rgb.subarray((w * h + 39) * 3, (w * h + 40) * 3));
});
