// A streaming GIF89a encoder for the small, flat palette of a grid. One
// previous index plane and the compressed blocks are kept, never RGBA video.
export const GridGif = (() => {
  // Keep the original sample times (including irregular supplemental reads).
  // GIF uses centiseconds. The last observation occupies the final 40 ms,
  // rather than an extra second of padding or a zero-delay frame.
  function schedule({ frames, duration }, smooth = true) {
    const total = Math.round(duration / 10);
    const tail = Math.min(4, Math.floor(total / 2));
    const times = new Map([[0, 0]]);
    for (const f of frames) {
      const t = Math.round(f.ms / 10);
      if (t >= 2 && t <= total - tail - 2) times.set(t, f.ms);
    }
    if (smooth) {
      for (let t = 8; t <= total - tail - 2; t += 8) {
        if (!times.has(t - 1) && !times.has(t) && !times.has(t + 1)) times.set(t, t * 10);
      }
    }
    const ticks = [];
    let last = -2;
    for (const [t, ms] of [...times].sort((a, b) => a[0] - b[0])) {
      if (t - last < 2) continue;
      ticks.push({ ms, delay: 0 });
      if (ticks.length > 1) ticks.at(-2).delay = t - last;
      last = t;
    }
    ticks.at(-1).delay = total - tail - last;
    ticks.push({ ms: duration, delay: tail });
    return ticks;
  }

  // Reserve colors from the actual local thumbnails. Median splits keep a
  // small portrait from being reduced to the two team colors by GIF indexing.
  function portraitColors(photos) {
    if (!photos?.size) return [];
    const pixels = [];
    for (const canvas of photos.values()) {
      const img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < img.length; i += 12)
        if (img[i + 3] > 128) pixels.push([img[i], img[i + 1], img[i + 2]]);
    }
    if (!pixels.length) return [];
    const partition = (arr, depth) => {
      const ranges = [0, 1, 2].map((ch) => {
        let lo = 255,
          hi = 0;
        for (const p of arr) {
          lo = Math.min(p[ch], lo);
          hi = Math.max(p[ch], hi);
        }
        return hi - lo;
      });
      const ch = ranges.indexOf(Math.max(...ranges));
      if (!depth || ranges[ch] < 6 || arr.length < 6)
        return [[0, 1, 2].map((c) => Math.round(arr.reduce((sum, p) => sum + p[c], 0) / arr.length))];
      arr.sort((a, b) => a[ch] - b[ch]);
      const i = arr.length >> 1;
      return [...partition(arr.slice(0, i), depth - 1), ...partition(arr.slice(i), depth - 1)];
    };
    return partition(pixels, 7);
  }
  function colors(swatches, photos) {
    const colors = [
      [0, 0, 0],
      [0, 0, 0],
      [255, 255, 255],
    ];
    for (const h of swatches) {
      const n = Number.parseInt(h.slice(1), 16);
      colors.push([n >> 16, (n >> 8) & 255, n & 255]);
    }
    // Give antialiased label edges their own ramps to white.
    const ramps = photos?.size ? 5 : 10;
    for (const c of colors.slice(1)) {
      for (let k = 1; k < ramps; k++) colors.push(c.map((x) => Math.round(x + ((255 - x) * k) / ramps)));
    }
    colors.push(...portraitColors(photos));
    for (let r = 0; r <= 255; r += 51)
      for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) colors.push([r, g, b]);
    const table = new Uint8Array(256 * 3);
    table.set(colors.slice(0, 256).flat());
    const cache = new Uint8Array(65536);
    function index(r, g, b) {
      const key = ((r & 248) << 8) | ((g & 252) << 3) | (b >> 3);
      if (cache[key]) return cache[key];
      let best = Infinity,
        choice = 1;
      for (let i = 3; i < table.length; i += 3) {
        const dr = r - table[i],
          dg = g - table[i + 1],
          db = b - table[i + 2];
        const d = dr * dr * 2 + dg * dg * 3 + db * db;
        if (d >= best) continue;
        best = d;
        choice = i / 3;
        if (!d) break;
      }
      return (cache[key] = choice);
    }
    return { table, index };
  }
  function compress(indices, out) {
    let bits = 9,
      next = 258,
      acc = 0,
      count = 0,
      block;
    const dict = new Map();
    function byte(n) {
      if (block === undefined || out[block] === 255) {
        block = out.length;
        out.push(0);
      }
      out[block]++;
      out.push(n & 255);
    }
    function code(n) {
      acc |= n << count;
      count += bits;
      while (count >= 8) {
        byte(acc);
        acc >>>= 8;
        count -= 8;
      }
    }
    code(256);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const value = indices[i],
        key = (prefix << 8) | value;
      const hit = dict.get(key);
      if (hit !== undefined) {
        prefix = hit;
        continue;
      }
      code(prefix);
      // A decoder installs the entry one code after the encoder.
      if (next === 1 << bits && bits < 12) bits++;
      if (next < 4096) dict.set(key, next++);
      else {
        code(256);
        bits = 9;
        next = 258;
        dict.clear();
      }
      prefix = value;
    }
    code(prefix);
    if (next === 1 << bits && bits < 12) bits++;
    code(257);
    if (count) byte(acc);
    out.push(0);
  }

  function create(w, h, swatches = [], photos) {
    if (![w, h].every((n) => Number.isInteger(n) && n > 0 && n <= 4096)) throw Error('GIF 尺寸无效');
    const { table, index } = colors(swatches, photos);
    const word = (n) => [n & 255, n >> 8];
    const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));
    const chunks = [
      Uint8Array.from([
        ...ascii('GIF89a'),
        ...word(w),
        ...word(h),
        247,
        0,
        0,
        ...table,
        0x21,
        0xff,
        11,
        ...ascii('NETSCAPE2.0'),
        3,
        1,
        0,
        0,
        0,
      ]),
    ];
    const previous = new Uint8Array(w * h);
    const diff = new Uint8Array(w * h);
    let lastDelay = 0;
    function push(rgba, delay) {
      if (rgba.length !== w * h * 4 || !Number.isInteger(delay) || delay < 2 || delay > 65535)
        throw Error('GIF 画面或时长无效');
      let x0 = w,
        y0 = h,
        x1 = -1,
        y1 = -1;
      for (let y = 0, k = 0; y < h; y++) {
        for (let x = 0; x < w; x++, k++) {
          const p = k * 4;
          const v = index(rgba[p], rgba[p + 1], rgba[p + 2]);
          if (previous[k] === v) {
            diff[k] = 0;
            continue;
          }
          previous[k] = diff[k] = v;
          if (x < x0) x0 = x;
          if (y < y0) y0 = y;
          if (x > x1) x1 = x;
          if (y > y1) y1 = y;
        }
      }
      if (x1 < 0) {
        if (lastDelay + delay <= 65535) {
          lastDelay += delay;
          chunks.at(-1).set(word(lastDelay), 4);
          return;
        }
        x0 = x1 = y0 = y1 = 0;
      }
      const width = x1 - x0 + 1,
        height = y1 - y0 + 1;
      // Disposal 1 keeps the previous canvas. Index zero means unchanged,
      // not a background color. Vacated tiles get the new board pixels.
      const out = [
        0x21,
        0xf9,
        4,
        5,
        ...word(delay),
        0,
        0,
        0x2c,
        ...word(x0),
        ...word(y0),
        ...word(width),
        ...word(height),
        0,
        8,
      ];
      const rect = new Uint8Array(width * height);
      for (let y = y0; y <= y1; y++) rect.set(diff.subarray(y * w + x0, y * w + x1 + 1), (y - y0) * width);
      compress(rect, out);
      chunks.push(Uint8Array.from(out));
      lastDelay = delay;
    }
    function finish() {
      if (!lastDelay) throw Error('没有可保存的画面');
      const bytes = new Uint8Array(chunks.reduce((n, a) => n + a.length, 1));
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      bytes[offset] = 0x3b;
      return bytes;
    }
    return { push, finish };
  }
  async function render(ctx, animation, renderer, { smooth = true, signal, progress, portraits } = {}) {
    const { width, height } = ctx.canvas;
    const gif = create(width, height, renderer.swatches, portraits);
    const ticks = schedule(animation, smooth);
    let updated = performance.now();
    for (const [i, t] of ticks.entries()) {
      signal?.throwIfAborted();
      renderer.draw(ctx, animation, animation.at(t.ms, smooth), portraits);
      gif.push(ctx.getImageData(0, 0, width, height).data, t.delay);
      if (performance.now() - updated > 32 || i === ticks.length - 1) {
        progress?.('正在生成 GIF', i + 1, ticks.length);
        await new Promise((resolve) => setTimeout(resolve, 0));
        updated = performance.now();
      }
    }
    signal?.throwIfAborted();
    return gif.finish();
  }
  return { create, schedule, render };
})();
