#!/usr/bin/env node
// Run the same measurements as the browser on decoded, local video frames.
// Only explicitly supplied local regular files are read. Never decodes audio.
import { spawn, execFileSync } from 'node:child_process';
import { statSync, realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { Vision } from '../web/vision.mjs';

const usage =
  'node tools/analyze_recording.mjs VIDEO [--start 0] [--seconds 180] [--fps 3] [--width 1440] [--frames]';
async function main() {
  const { positionals, values: args } = parseArgs({
    allowPositionals: true,
    options: {
      start: { type: 'string' },
      seconds: { type: 'string' },
      fps: { type: 'string' },
      width: { type: 'string' },
      frames: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (args.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1) throw Error(usage);
  const path = realpathSync(positionals[0]);
  if (!statSync(path).isFile()) throw Error('需要本地文件');
  const start = Number(args.start ?? 0),
    fps = Number(args.fps ?? 3),
    seconds = Number(args.seconds ?? 180),
    width = Number(args.width ?? 1440);
  if (
    !Number.isFinite(start) ||
    start < 0 ||
    !(fps >= 1 && fps <= 12) ||
    !(seconds > 0 && seconds <= 3600) ||
    !Number.isInteger(width) ||
    width < 480 ||
    width > 2560
  )
    throw Error('请检查起点、时长 (0–3600 秒)、采样率 (1–12) 和宽度 (480–2560)');
  const source = ['-v', 'error', '-protocol_whitelist', 'file,pipe'];
  const probe = JSON.parse(
    execFileSync(
      'ffprobe',
      [...source, '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', path],
      { encoding: 'utf8' }
    )
  );
  const stream = probe.streams[0];
  if (!stream || !stream.width || !stream.height) throw Error('未找到可读视频画面');
  const height = Math.round((width * stream.height) / stream.width / 2) * 2;
  if (height > 2560 || height < 120) throw Error('请使用横屏录像或截图');
  const child = spawn(
    'ffmpeg',
    [
      ...source,
      '-nostdin',
      '-ss',
      String(start),
      '-noautorotate',
      '-i',
      path,
      '-t',
      String(seconds),
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      `fps=${fps}:start_time=0:round=up,scale=${width}:${height}:flags=fast_bilinear`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  });
  const data = Buffer.alloc(width * height * 4),
    frames = [];
  let filled = 0;
  for await (const chunk of child.stdout) {
    let pos = 0;
    while (pos < chunk.length) {
      const n = chunk.copy(data, filled, pos, Math.min(chunk.length, pos + data.length - filled));
      pos += n;
      filled += n;
      if (filled === data.length) {
        const time = Math.round(1000 * (start + frames.length / fps));
        frames.push(Vision.analyze({ width, height, data }, time));
        filled = 0;
      }
    }
  }
  if ((await done) || filled || !frames.length) throw Error('没有读到完整视频帧，请检查起点和 FFmpeg');
  const rounds = Vision.rounds(frames);
  const extra_samples = await Vision.refineScores(frames, rounds, (time) => {
    const rgba = execFileSync(
      'ffmpeg',
      [
        ...source,
        '-nostdin',
        '-ss',
        String(time / 1000),
        '-noautorotate',
        '-i',
        path,
        '-map',
        '0:v:0',
        '-an',
        '-sn',
        '-dn',
        '-frames:v',
        '1',
        '-vf',
        `scale=${width}:${height}:flags=fast_bilinear`,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        'pipe:1',
      ],
      { maxBuffer: width * height * 4 + 8192 }
    );
    if (!rgba.length) return null;
    return Vision.analyze({ width, height, data: rgba }, time);
  });
  const result = {
    schema: 'jcc-vision/1',
    file: basename(path),
    width,
    height,
    start_ms: Math.round(start * 1000),
    fps,
    samples: frames.length,
    extra_samples,
    rounds,
  };
  if (args.frames) result.frames = frames;
  console.log(JSON.stringify(result));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
