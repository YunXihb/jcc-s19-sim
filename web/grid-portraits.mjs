// Local-only thumbnails. The caller owns the canvases; numeric traces never
// include crops, filenames, URLs, or any browser storage references.
export const GridPortraits = (() => {
  function region(b, bars, w, h) {
    if (!b || ![b.x, b.y, b.width, w, h].every(Number.isInteger) || b.width < 20 || b.width > 160)
      return null;
    const scale = b.width / 62;
    const radius = Math.round(20 * scale);
    const x = Math.round(b.x + b.width / 2) - radius;
    const y = Math.round(b.y + (b.slots ? 59 : 40) * scale) - radius;
    const size = radius * 2;
    if (x < 0 || y < 0 || x + size > w || y + size > h) return null;
    // Do not crop a lower unit's bar instead of this unit's model.
    if (
      bars.some(
        (other) =>
          other !== b &&
          other.x + other.width > x &&
          other.x - 14 * scale < x + size &&
          other.y + 11 * scale > y &&
          other.y - 6 * scale < y + size
      )
    )
      return null;
    return { x, y, size };
  }
  function quality(data) {
    // A flat background, full black frame, or flash is not a portrait.
    let total = 0,
      sum = 0,
      square = 0,
      contrast = 0,
      previous = 0;
    for (let i = 0; i < data.length; i += 4) {
      const l = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
      sum += l;
      square += l * l;
      if (total) contrast += Math.min(45, Math.abs(l - previous));
      previous = l;
      total++;
    }
    const mean = sum / total;
    const sd = Math.sqrt(Math.max(0, square / total - mean * mean));
    if (!total || mean < 12 || mean > 244 || sd < 10 || contrast < total * 1.2) return 0;
    return Math.min(72, sd) + (2 * contrast) / total;
  }
  function crop(image, { x, y, size }, manual = false) {
    const thumb = document.createElement('canvas');
    thumb.width = thumb.height = 64;
    const ctx = thumb.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, x, y, size, size, 0, 0, 64, 64);
    const score = manual ? 1 : quality(ctx.getImageData(0, 0, 64, 64).data);
    return { score, image: thumb };
  }
  async function collect(data, read, signal) {
    const result = new Map(),
      scores = new Map();
    let decoded = 0;
    for (const f of data.frames) {
      if (f.at_ms > 1250 || decoded >= 4) break;
      const list = [];
      for (const u of f.units) {
        if (u.state !== 'observed' || !Number.isInteger(u.bar_index)) continue;
        const box = region(f.bars[u.bar_index], f.bars, data.width, data.height);
        if (box) list.push({ ...box, instance: u.instance });
      }
      if (!list.length) continue;
      signal?.throwIfAborted();
      const batch = await read(f.source_ms, list);
      signal?.throwIfAborted();
      decoded++;
      for (const [i, { instance }] of list.entries()) {
        const p = batch?.[i];
        // Prefer the earliest view unless the later one is distinctly sharper.
        if (!p?.image || !(p.score > (scores.get(instance) || 0) * 1.25)) continue;
        result.set(instance, p.image);
        scores.set(instance, p.score);
      }
      if (result.size === data.roster.length) break;
    }
    return result;
  }
  async function fromFile(file) {
    if (!file || !/^image\/(png|jpeg|webp)$/i.test(file.type) || file.size > 15 * 1024 * 1024)
      throw Error('请选择小于 15 MB 的 PNG、JPG 或 WebP 头像。');
    const image = await createImageBitmap(file);
    try {
      const size = Math.min(image.width, image.height);
      return crop(image, { x: (image.width - size) / 2, y: (image.height - size) / 2, size }, true).image;
    } finally {
      image.close();
    }
  }
  // Never patch the observed roster. The renderer can label an unknown unit
  // and distinguish two copies of a champion without editing the saved trace.
  function resolve(roster, library, cropped, edits) {
    const photos = new Map(),
      sources = new Map();
    const display = roster.map((p) => {
      const edit = edits?.get(p.instance);
      const hero = edit && Object.hasOwn(edit, 'hero') ? edit.hero : p.hero;
      const local = hero == null ? null : library.canvas('hero', hero);
      const value = edit?.photo || local || cropped?.get(p.instance);
      if (value) {
        photos.set(p.instance, value);
        sources.set(p.instance, edit?.photo ? '手动换图' : local ? '图标库' : '录像截取');
      }
      return hero === p.hero ? p : { ...p, hero };
    });
    return { roster: display, photos, sources };
  }
  return { region, quality, crop, collect, fromFile, resolve };
})();
