// Shared by the standalone converter and the studio. Files stay on this device.
export const IconPicker = (() => {
  const kinds = { hero: '棋子', item: '装备', trait: '羁绊', augment: '强化' };
  function transaction(mode, op) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('AlphaJCC-art-1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('thumbnails');
      request.onerror = request.onblocked = () => reject(Error('本机存储不可用'));
      request.onsuccess = () => {
        const db = request.result;
        try {
          const tx = db.transaction('thumbnails', mode);
          const result = op(tx.objectStore('thumbnails'));
          tx.oncomplete = () => resolve(result?.result);
          tx.onabort = tx.onerror = () => reject(Error('本机存储不可用'));
        } catch (e) {
          reject(e);
        } finally {
          db.close();
        }
      };
    });
  }
  async function save(entries) {
    const rows = [];
    const encoded = new Map();
    for (const [key, icon] of entries) {
      if (!encoded.has(icon)) {
        const blob = await new Promise((resolve) => icon.canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw Error('无法保存缩略图');
        encoded.set(icon, blob);
      }
      rows.push([key, encoded.get(icon)]);
    }
    await transaction('readwrite', (s) => (rows.length ? s.put(rows, 'current') : s.delete('current')));
  }
  function attach(lib, changed) {
    const hasBundled = () => (lib.defaults?.size || 0) > 0;
    const clearLabel = () => (hasBundled() ? '清空自定义图标' : '清空图标');
    const modal = document.createElement('dialog');
    modal.className = 'art-panel';
    modal.setAttribute('aria-labelledby', 'art-title');
    modal.innerHTML = `<div class="art-head"><h2 id="art-title">本机图标库</h2>
      <button type="button" data-ui="close" aria-label="关闭图标库">×</button></div>
      <p>${
        hasBundled()
          ? '已内置原仓库 <b>viewer/portraits</b> 全部 94 个棋子头像。仍可选择本地文件夹、ZIP 或图片覆盖头像，或按下方文件名补齐装备、羁绊与强化图标。'
          : '选择原项目的 <b>viewer/portraits</b> 文件夹或项目 ZIP，按编号匹配 94 个棋子形态。也可以按国服 ID 或下方文件名补图。'
      }</p>
      <div class="art-upload"><button type="button" data-ui="folder">选择文件夹</button>
      <button type="button" data-ui="files">选择 ZIP 或图片</button>
      <input data-ui="dir" type="file" webkitdirectory multiple hidden>
      <input data-ui="file" type="file" multiple accept=".zip,.png,.webp,.jpg,.jpeg" hidden></div>
      <div class="art-message" aria-live="polite"></div>
      <div class="art-tabs" aria-label="素材分类"></div>
      <div class="art-search"><input type="search" placeholder="搜索名称、ID 或文件名" aria-label="查找图标">
      <label><input type="checkbox" data-ui="missing"> 只看缺图</label></div>
      <div class="art-list"></div>
      <div class="art-foot"><label><input type="checkbox" data-ui="save"> 在此浏览器记住缩略图</label>
      <button type="button" data-ui="clear">${clearLabel()}</button></div>`;
    document.body.append(modal);
    const field = (name) => modal.querySelector('[data-ui="' + name + '"]');
    const search = modal.querySelector('input[type=search]'),
      group = modal.querySelector('.art-tabs'),
      list = modal.querySelector('.art-list');
    let kind = 'hero',
      busy = false,
      cleared = false;
    const note = (s, bad = false) => {
      const line = modal.querySelector('.art-message');
      line.textContent = s;
      line.classList.toggle('art-warn', bad);
    };
    const status = () => {
      const count = lib.counts();
      const loadedTotal = lib.total ? lib.total() : lib.entries.size;
      for (const el of document.querySelectorAll('[data-art-status]')) {
        el.textContent = loadedTotal ? '图标库 · ' + loadedTotal : '图标库';
      }
      for (const key of Object.keys(kinds)) {
        const button = group.querySelector('[data-kind="' + key + '"]');
        button.textContent =
          kinds[key] + ' ' + count[key] + '/' + [...lib.keys.values()].filter((r) => r.kind === key).length;
        button.setAttribute('aria-pressed', kind === key);
      }
    };
    const preview = () => {
      status();
      const fragment = document.createDocumentFragment(),
        filter = search.value.trim().toLowerCase();
      for (const [key, r] of lib.keys) {
        if (r.kind !== kind) continue;
        const icon = lib.get ? lib.get(key) : lib.entries.get(key);
        if (icon && field('missing').checked) continue;
        const expected = kind === 'hero' ? r.i + '.png' : (r.stem || r.id) + '.png';
        if (
          filter &&
          ![r.label, r.id, expected, r.stem].some((x) => String(x).toLowerCase().includes(filter))
        )
          continue;
        const row = document.createElement('div'),
          thumb = document.createElement('span'),
          text = document.createElement('div');
        row.className = 'art-cell';
        if (icon) {
          const img = new Image();
          img.src = icon.uri;
          img.alt = '';
          thumb.append(img);
        } else thumb.textContent = kind === 'hero' ? r.i : '—';
        const name = document.createElement('b'),
          file = document.createElement('small');
        name.textContent = r.label;
        file.textContent = expected;
        row.title = [r.label, r.id, expected, r.stem].filter(Boolean).join(' · ');
        text.append(name, file);
        row.append(thumb, text);
        fragment.append(row);
      }
      if (!fragment.childNodes.length)
        fragment.append(search.value ? '没有符合条件的图标' : '这一类图标已齐全');
      list.replaceChildren(fragment);
      list.scrollTop = 0;
    };
    const resetClear = () => {
      cleared = false;
      field('clear').textContent = clearLabel();
    };
    function lock(active) {
      busy = active;
      for (const name of ['folder', 'files', 'close', 'clear', 'save']) field(name).disabled = busy;
      if (!busy) field('clear').disabled = !lib.entries.size;
      modal.setAttribute('aria-busy', String(busy));
    }
    async function keep() {
      try {
        await save(field('save').checked ? lib.entries : []);
        return true;
      } catch {
        note('浏览器存储不可用。当前页仍可使用，已保存的内容可能未更新。', true);
        return false;
      }
    }
    async function add(files) {
      if (!files.length || busy) return;
      lock(true);
      resetClear();
      try {
        note('正在核对文件名…');
        const { loaded, invalid, matched } = await lib.add(files, (n, total) =>
          note('正在读取图标 ' + n + ' / ' + total)
        );
        if (loaded) {
          const counts = lib.counts();
          if (!counts[kind]) kind = Object.keys(kinds).find((k) => counts[k]) || 'hero';
          field('missing').checked = false;
          search.value = '';
          preview();
          changed();
          if (field('save').checked && !(await keep())) return;
        }
        note(
          (loaded
            ? '已匹配 ' + loaded + ' 个图标。'
            : !matched
              ? '没有匹配的文件名，请查看下方命名示例。'
              : '没有读到可用图片。') + (invalid ? '有 ' + invalid + ' 个文件损坏、过大或格式不支持。' : ''),
          !loaded || invalid > 0
        );
      } catch (err) {
        note(err.message || '读取失败，请改选文件夹。', true);
      } finally {
        lock(false);
      }
    }
    for (const key of Object.keys(kinds)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.kind = key;
      b.onclick = () => {
        kind = key;
        search.value = '';
        preview();
      };
      group.append(b);
    }
    for (const [action, input] of [
      ['folder', 'dir'],
      ['files', 'file'],
    ]) {
      field(action).onclick = () => field(input).click();
      field(input).onchange = () => {
        const files = Array.from(field(input).files);
        field(input).value = '';
        add(files);
      };
    }
    search.oninput = field('missing').onchange = preview;
    field('save').onchange = async () => {
      lock(true);
      const enabled = field('save').checked;
      if (await keep()) note(enabled ? '缩略图将保存在当前浏览器和地址。' : '已移除浏览器中保存的缩略图。');
      else field('save').checked = !enabled;
      lock(false);
    };
    field('clear').onclick = async () => {
      if (!cleared) {
        cleared = true;
        field('clear').textContent = hasBundled() ? '确认恢复默认' : '确认清空';
        note(
          hasBundled()
            ? '仅清除自定义图标并恢复内置棋子头像，原始文件和阵容都会保留。'
            : '仅清空图标库，原始文件和阵容都会保留。'
        );
        return;
      }
      lock(true);
      resetClear();
      lib.clear();
      field('save').checked = false;
      preview();
      changed();
      if (await keep())
        note(lib.defaults?.size ? '已清除自定义图标，恢复内置棋子头像。' : '图标库已清空。');
      lock(false);
    };
    field('close').onclick = () => modal.close();
    modal.onclose = () => {
      if (!modal.open) list.replaceChildren();
    };
    modal.oncancel = (e) => {
      if (busy) e.preventDefault();
    };
    modal.onkeydown = (e) => e.stopPropagation();
    for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
      modal.addEventListener(type, (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (type === 'drop' && !busy) {
          const files = Array.from(e.dataTransfer?.files || []);
          if (files.length) add(files);
          else note('请点“选择文件夹”导入目录，或拖入图片和 ZIP。', true);
        }
      });
    }
    note('仅在本机读取 PNG、JPG 和 WebP。每张最多 4 MB，缺图时保留文字。');
    const ready = (async () => {
      lock(true);
      try {
        const rows = await transaction('readonly', (s) => s.get('current'));
        if (!Array.isArray(rows) || !rows.length) return;
        const cache = new Map();
        for (const pair of rows.slice(0, lib.keys.size)) {
          if (!Array.isArray(pair)) continue;
          const [key, blob] = pair;
          if (!lib.keys.has(key) || !(blob instanceof Blob)) continue;
          try {
            if (!cache.has(blob)) cache.set(blob, await LocalIcons.image(blob));
            lib.entries.set(key, cache.get(blob));
          } catch {
            /* A stale thumbnail should not block the other icons. */
          }
        }
        field('save').checked = true;
        if (lib.entries.size) changed();
      } catch {
        /* Storage can be disabled. Explicit imports still work. */
      } finally {
        lock(false);
        status();
        if (modal.open) preview();
      }
    })();
    function open(files) {
      resetClear();
      preview();
      if (!modal.open) modal.showModal();
      if (files?.length) ready.then(() => add(files));
    }
    return { open, ready, isOpen: () => modal.open };
  }
  return { attach };
})();
