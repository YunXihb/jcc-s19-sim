// Board geometry always comes from the engine, including the opponent rotation.
const edge = 58;
const point = (cell) => [tiles[cell].x + edge, tiles[cell].y + edge];
const defaultCell = () => idFor('board', 'A' + Math.ceil(data.grid.columns / 2));
const hex = 'M0 -44 38 -22V22L0 44 -38 22V-22Z';
const idFor = (side, at) => heroAt(side, at).cell;
const starMark = 'M0 -5 1.6 -1.6 5 -1.4 2.5 1 3 4.6 0 2.9 -3 4.6 -2.5 1 -5 -1.4 -1.6 -1.6Z';
function boardGrid(edit) {
  return tiles
    .map((t) => {
      const [x, y] = point(t.cell);
      const label = team[t.side] + ' ' + t.at;
      return `<g class="tile ${t.side}" transform="translate(${x} ${y})" data-cell="${t.cell}"
      ${edit ? `${act('selectCell', t.cell)} role="button" aria-label="${label}" tabindex="0"` : ''}>
      <path d="${hex}"/><text y="4">${t.at}</text></g>`;
    })
    .join('');
}
function mapFrame(grid, pieces, extra = '') {
  const extent = (key) => Math.ceil(Math.max(...tiles.map((t) => t[key])) + edge * 2);
  return `<svg class="hexmap" viewBox="0 0 ${extent('x')} ${extent('y')}" aria-label="双方站位图">
    <defs><path id="hex" d="${hex}"/></defs>
    <g class="cells">${grid}</g>
    <g class="map-traces">${extra}</g>
    <g class="markers">${pieces}</g></svg>`;
}
function marker(m, cell, selected, frame = null) {
  const [x, y] = point(cell),
    fullName = memberDisplayName(m),
    name = formatBoardTokenLabel(m, heroes, traits);
  const live = frame !== null;
  const portrait = boardPortrait(m.id);
  const labelY = portrait ? (live || !m.items.length ? 20 : 14) : 6;
  const stars = Array.from(
    { length: m.star || 0 },
    (_, i) =>
      `<path d="${starMark}" class="rank-star" transform="translate(${(i - (m.star - 1) / 2) * 12} ${portrait ? -23 : -18})"/>`
  ).join('');
  const title = live
    ? `${team[m.side]} ${fullName} · 生命 ${frame.hp} / ${frame.max_hp} · 护盾 ${frame.shield}`
    : [team[m.side], m.at, fullName, m.star + '星', ...m.items.map((id) => items.get(id).name)].join(' ');
  const symbols = live
    ? ''
    : m.items
        .map((id, i) => {
          const item = items.get(id);
          const uri = artLibrary.uri('item', id);
          const label = item.name.replace('光明版', '').slice(0, 1);
          return `<g transform="translate(${(i - (m.items.length - 1) / 2) * 17} ${portrait ? 26 : 20})"><rect rx="3" x="-7.5" y="-7.5" width="15" height="15"/>${uri ? `<image href="${uri}" x="-7" y="-7" width="14" height="14"/>` : `<text y="4">${label}</text>`}</g>`;
        })
        .join('');
  const hp = live ? limit(frame.hp / Math.max(frame.max_hp, 1), 0, 1) : 0;
  const mp = live ? limit(frame.mana / Math.max(frame.mana_cap, 1), 0, 1) : 0;
  return `<g transform="translate(${x} ${y})" data-cell="${cell}" data-actor="${m.actor}"
    ${act(live ? 'focusActor' : 'selectCell', live ? m.actor : cell)}
    role="button" tabindex="0" aria-label="${esc(title)}" class="piece ${m.side} ${portrait ? 'has-photo' : ''} ${selected ? 'selected' : ''} ${live ? 'live' : ''}"><title>${esc(title)}</title>
    <use href="#hex" class="token"/>${portrait}<use href="#hex" class="bevel" transform="scale(.89)"/>
    ${selected ? `<use href="#hex" class="pick-ring"/><path class="pick-notch" d="M-34 -18v36M34 -18v36"/>` : ''}
    ${
      live
        ? `<g transform="translate(0 ${portrait ? -6 : 0})"><rect class="bar-bg" x="-24" y="-19" width="48" height="11" rx="2"/>
      <rect x="-23" y="-18" height="5" width="${46 * hp}" rx="1" fill="#83ee85"/>
      <rect x="-23" y="-12" width="${46 * mp}" height="3" rx="1" fill="#49bdff"/>
      ${frame.shield > 0 ? '<path d="M-5 -25h10v4l-5 3-5-3Z" fill="#ffcf75"/>' : ''}</g>`
        : stars
    }
    <text class="piece-name" style="font-size:${Math.min(portrait ? 14 : 17, (portrait ? 57 : 63) / name.length)}px" y="${labelY}">${esc(name)}</text>
    <g class="charms">${symbols}</g></g>`;
}
function renderTokens() {
  const host = $('.editor .markers');
  if (!host) return;
  host.innerHTML = state.draft
    .flatMap((t) => t.members)
    .map((m) => marker(m, m.cell, m.cell === state.cell))
    .join('');
  const selected = unitAt(state.cell);
  $$('.editor .tile').forEach((tile) => {
    const n = +tile.dataset.cell,
      info = unitAt(n);
    tile.classList.toggle('cursor', n === state.cell && !selected.unit);
    tile.setAttribute('tabindex', info.unit ? '-1' : '0');
    tile.setAttribute('aria-hidden', info.unit ? 'true' : 'false');
    tile.classList.toggle(
      'valid',
      (state.arm !== null && !info.unit) || (state.move !== null && info.side === tiles[state.move].side)
    );
  });
  $$('.team-count').forEach((el) => (el.textContent = state.request[el.dataset.side].length));
  $('#board-hint').textContent =
    state.arm != null
      ? `选择落点放置 ${costLabel(state.arm)} · Esc 取消`
      : state.move != null
        ? '选择同侧目标格，可交换棋子 · Esc 取消'
        : '拖动换位，选空格后点击棋子上阵';
}
function current() {
  return { name: state.name, request: clone(state.request), cell: state.cell };
}
function persist() {
  writeLocal('draft', current());
}
function normalized(request, draft) {
  const result = clone(request);
  for (const [i, side] of sides.entries()) {
    result[side] = draft[i].members.map((m) => ({
      hero: m.id,
      at: m.at,
      star: m.star,
      items: m.items,
      ...(m.timed_items?.length ? { timed_items: m.timed_items } : {}),
    }));
  }
  result.review = false;
  return result;
}
// Verify edits on the Rust side before publishing. A failed edit leaves the last valid draft intact.
async function commit(next, { name = state.name, cell = state.cell, record = true, reset = false } = {}) {
  const draft = await api('preview', next);
  if (state.page === 'replay') pause();
  if (state.page === 'actual') evidence.node?.pause?.();
  if (record && state.request) {
    state.undo.push(current());
    if (state.undo.length > 60) state.undo.shift();
    state.redo = [];
  }
  state.name = name;
  state.request = normalized(next, draft);
  state.draft = draft;
  state.cell = cell;
  state.arm = state.move = null;
  state.synergySide = tiles[cell].side;
  state.report = null;
  state.experiment = null;
  if (reset) {
    state.library = 'hero';
    state.search = state.trait = state.cost = '';
    state.kind = '全部';
  }
  persist();
  if (modal.open) modal.close();
  if (state.page !== 'edit' || reset) {
    state.page = 'edit';
    renderPage();
  } else updateEditor();
}
function preferredCell(request) {
  const u =
    request.board.find((u) => u.timed_items?.length) ||
    request.board.find((u) => u.items?.length) ||
    request.board.at(-1) ||
    request.opponent[0];
  return u
    ? idFor(request.board.includes(u) ? 'board' : 'opponent', u.at.toUpperCase().trim())
    : defaultCell();
}
function loadFormation(request, name) {
  return task(async () => {
    const checked = await api('check', request);
    await commit(checked.request, { name, cell: preferredCell(checked.request), reset: true });
  });
}
function edit(fn, newCell = state.cell) {
  return task(async () => {
    const next = clone(state.request);
    fn(next);
    const builtin = data.presets.some((p) => p.name === state.name) || state.name.startsWith('自定义阵容 · ');
    const name = builtin ? '自定义阵容 · ' + next.board.length + 'v' + next.opponent.length : state.name;
    await commit(next, { cell: newCell, name });
  });
}
function historyStep(from, to) {
  if (!state[from].length) return;
  return task(async () => {
    const previous = current(),
      restore = state[from].at(-1);
    await commit(restore.request, { ...restore, record: false, reset: true });
    state[from].pop();
    state[to].push(previous);
    updateEditor();
  });
}
actions.undo = () => historyStep('undo', 'redo');
actions.redo = () => historyStep('redo', 'undo');
actions.swap = () =>
  edit(
    (r) => {
      [r.board, r.opponent] = [r.opponent, r.board];
      [r.augments, r.opponent_augments] = [r.opponent_augments, r.augments];
      [r.board_options, r.opponent_options] = [r.opponent_options, r.board_options];
    },
    tiles.length - 1 - state.cell
  );
function mirrorAt(at) {
  return at ? at.trim()[0].toUpperCase() + (data.grid.columns + 1 - Number(at.trim()[1])) : at;
}
actions.mirror = () => {
  const t = tiles[state.cell];
  return edit(
    (r) => {
      for (const p of r[t.side]) p.at = mirrorAt(p.at);
      const o = r[t.side + '_options'];
      for (const k of ['instruments', 'copies']) o[k] = o[k].map(mirrorAt);
      for (const k of ['spotlight', 'idol']) o[k] = mirrorAt(o[k]);
    },
    idFor(t.side, mirrorAt(t.at))
  );
};
actions.clear = () =>
  ask('清空棋盘', '将移除双方棋子、强化和站位条件。可用撤销恢复。', '清空双方', () =>
    edit((r) => {
      for (const side of sides) {
        r[side] = [];
        r[side + '_options'] = clone(data.presets[0].request.board_options);
      }
      r.augments = [];
      r.opponent_augments = [];
    }, defaultCell())
  );
actions.selectCell = (value) => {
  const cell = +value;
  if (state.arm !== null) return deploy(state.arm, cell);
  if (state.move !== null) return moveUnit(state.move, cell);
  state.cell = cell;
  state.synergySide = tiles[cell].side;
  updateEditor();
};
function moveUnit(src, dst) {
  const a = unitAt(src),
    b = unitAt(dst);
  if (!a.unit || src === dst) {
    state.move = null;
    return updateEditor();
  }
  if (a.side !== b.side) throw Error('棋子只能在本方半场内移动');
  return edit((r) => {
    r[a.side][a.index].at = b.t.at;
    if (b.unit) r[b.side][b.index].at = a.t.at;
  }, dst);
}
function deploy(id, cell) {
  const { t, unit } = unitAt(cell);
  if (unit) throw Error('请选择空格，或用「更换」替换当前棋子');
  return edit((r) => r[t.side].push({ hero: id, star: r.star, at: t.at, items: [] }), cell);
}
actions.hero = (value) => {
  const id = +value;
  if (!unitAt(state.cell).unit) return deploy(id, state.cell);
  state.arm = state.arm === id ? null : id;
  state.move = null;
  updateEditor();
};
actions.move = () => {
  state.move = state.move === state.cell ? null : state.cell;
  state.arm = null;
  updateEditor();
};
actions.remove = () => {
  const { side, index } = unitAt(state.cell);
  if (index >= 0)
    return edit((r) => {
      r[side].splice(index, 1);
      if (!r[side].length) {
        r[side + '_options'] = clone(data.presets[0].request.board_options);
        r[side === 'board' ? 'augments' : 'opponent_augments'] = [];
      }
    });
};
function changeUnit(fn) {
  const { index, side } = unitAt(state.cell);
  if (index < 0) throw Error('请先选中要编辑的棋子');
  return edit((r) => fn(r[side][index]));
}
actions.rank = (value) => changeUnit((u) => (u.star = +value));
actions.equip = (value) =>
  changeUnit((u) => {
    if (u.items.length === 3) throw Error('已装备三件，请先卸下一件');
    u.items.push(+value);
  });
actions.unequip = (value) => changeUnit((u) => u.items.splice(+value, 1));
actions.replaceHero = (value) => changeUnit((u) => (u.hero = +value));

function libraryHeader() {
  return `<div class="library-head">
    <div class="tabs row">
      ${['hero', 'item'].map((id, i) => btn('library', i ? '装备库' : '棋子库', i ? 'sword' : 'grid', 'tab ' + (state.library === id ? 'active' : ''), id)).join('')}
      <span class="muted" id="count"></span>
    </div>
    <div class="search">${icon('search', 16)}<input id="search" data-input="filter" autocomplete="off" value="${esc(state.search)}" placeholder="${state.library === 'hero' ? '搜索棋子或羁绊' : '搜索装备名称'}" aria-label="搜索棋子或装备"></div>
    <div class="filters row" id="filters"></div></div>
    <div class="library-list scroll" id="units"></div>`;
}
function heroCard(h, action = 'hero') {
  const s = stats(h),
    highlight = action === 'hero' && state.arm === h.id;
  const displayName = costLabel(h.id);
  const labels = h.traits.map((id) => traits.get(id).name).join(' · ');
  return `<button class="hero-card cost-${s.cost} ${highlight ? 'armed' : ''}" ${act(action, h.id)}
    title="${esc(displayName)} (${h.id}) · ${s.cost}费${s.role} · ${esc(labels)}" aria-label="${esc(displayName)}">
    ${badge(h)}<span><b>${esc(displayName)}</b><small>${esc(labels)}</small></span>
    <sup>${s.cost}</sup></button>`;
}
const groupIcons = ['gem', 'sword', 'magic', 'crown', 'flag', 'grid'];
function itemCard(item) {
  const cat = category(item);
  return `<button class="item-card" ${act('equip', item.id)} title="${item.name}">
    <span class="item-icon i-${itemClasses.indexOf(cat)}">${artTag('item', item.id, icon(groupIcons[itemClasses.indexOf(cat)], 17))}</span>
    <span>${esc(item.name)}</span></button>`;
}
function specialTraitPanel(info) {
  const related = (info.relatedHeroIds || [])
    .map((id) => heroes.get(id))
    .filter((h) => h && (!state.cost || +state.cost === stats(h).cost));
  const jump = info.relatedTraitId
    ? `<div class="row gap8">${btn('filterTrait', '查看关联羁绊 · ' + (traits.get(info.relatedTraitId)?.name || info.relatedTraitId), 'search', 'btn soft', info.relatedTraitId)}</div>`
    : '';
  return `<div class="empty"><b>${esc(info.name)} · ${esc(info.summary)}</b><p class="hint">${esc(info.note)}</p>${jump}</div>${
    related.length
      ? `<p class="hint">关联基础形态（不直接带「${esc(info.name)}」标签）</p>${related.map((h) => heroCard(h)).join('')}`
      : ''
  }`;
}
function renderLibrary() {
  const isHero = state.library === 'hero';
  const term = state.search.trim().toLowerCase();
  const specialSelected =
    isHero && state.trait ? specialTraitInfo(+state.trait, data.catalog.heroes, data.catalog.traits) : null;
  const list = isHero
    ? data.catalog.heroes.filter(
        (h) =>
          (!state.cost || +state.cost === stats(h).cost) &&
          (!state.trait || h.traits.includes(+state.trait)) &&
          [h.name, costLabel(h.id), h.id, stats(h).role, ...h.traits.map((t) => traits.get(t).name)]
            .join(' ')
            .toLowerCase()
            .includes(term)
      )
    : data.catalog.items.filter(
        (i) =>
          (state.kind === '全部' || category(i) === state.kind) &&
          [i.id, i.name].join(' ').toLowerCase().includes(term)
      );
  if (isHero) {
    const { direct, special } = partitionTraitFilters(data.catalog.traits, data.catalog.heroes);
    const specialGroup = special.length
      ? `<optgroup label="特殊（无基础持有者）">${special
          .map((t) => opt(t.id, `${t.name} · 特殊`, state.trait))
          .join('')}</optgroup>`
      : '';
    $('#filters').innerHTML =
      `<div class="chipline row">${['', 1, 2, 3, 4, 5, 7].map((n) => btn('cost', n || '全部', '', 'filter ' + (String(n) === state.cost ? 'active' : ''), n, `title="${n ? n + '费' : '全部费用'}"`)).join('')}</div>
    <select class="trait-filter" data-change="trait" aria-label="羁绊筛选">${opt('', '羁绊', state.trait) + direct.map((t) => opt(t.id, t.name, state.trait)).join('') + specialGroup}</select>`;
  } else {
    $('#filters').innerHTML = itemClasses
      .map((s) => btn('kind', s, '', 'filter ' + (state.kind === s ? 'active' : ''), s))
      .join('');
  }
  const matchedSpecial =
    isHero && !specialSelected && !list.length && term
      ? matchingSpecialTraits(term, data.catalog.traits, data.catalog.heroes)
      : [];
  $('#count').textContent = specialSelected ? '0 · 特殊' : list.length;
  const host = $('#units');
  const previousScroll = host.scrollTop;
  host.innerHTML = list.length
    ? list.map((item) => (isHero ? heroCard(item) : itemCard(item))).join('')
    : specialSelected
      ? specialTraitPanel(specialSelected)
      : matchedSpecial.length
        ? matchedSpecial.map((info) => specialTraitPanel(info)).join('')
        : empty('没有符合条件的结果');
  host.scrollTop = previousScroll;
}
actions.library = (id) => {
  state.library = id;
  state.search = state.cost = state.trait = '';
  state.kind = '全部';
  state.arm = state.move = null;
  $('#library').innerHTML = libraryHeader();
  renderLibrary();
  renderTokens();
};
function filterLibrary() {
  $('#units').scrollTop = 0;
  renderLibrary();
}
inputs.filter = (el) => {
  state.search = el.value;
  filterLibrary();
};
actions.cost = (value) => {
  state.cost = state.cost === value ? '' : value;
  filterLibrary();
};
actions.kind = (value) => {
  state.kind = value;
  filterLibrary();
};
changes.trait = (el) => {
  state.trait = el.value;
  filterLibrary();
};

function picker(isItem, action) {
  const title = isItem ? '添加装备' : action === 'replaceHero' ? '更换棋子' : '添加棋子';
  const list = isItem ? data.catalog.items : data.catalog.heroes;
  dialog(
    title,
    `<div class="search">${icon('search')}<input autofocus aria-label="筛选" id="picker-filter" placeholder="${isItem ? '装备名称' : '名称、羁绊或费用'}" data-input="picker"></div><div id="picker-list"></div>`,
    '',
    'wide'
  );
  inputs.picker = (el) => {
    const term = el.value.trim().toLowerCase();
    const choices = list.filter((e) =>
      (isItem
        ? [e.name, category(e)]
        : [e.name, costLabel(e.id), e.id, stats(e).cost + '费', ...e.traits.map((id) => traits.get(id).name)]
      )
        .join(' ')
        .toLowerCase()
        .includes(term)
    );
    $('#picker-list').innerHTML =
      choices.map((e) => (isItem ? itemCard(e) : heroCard(e, action))).join('') || empty('没有匹配结果');
  };
  inputs.picker($('#picker-filter'));
  $('#picker-filter').focus();
}
actions.pickItem = () => picker(true);
actions.pickHero = () => picker(false, 'hero');
actions.replace = () => picker(false, 'replaceHero');

function inspector() {
  const { unit, t, side } = unitAt(state.cell);
  if (!unit) {
    return `<div class="selected-head row spread"><h3>空格 · ${t.at}</h3>${tag(side)}</div>
      <div class="blank-slot">${icon('grid', 44)}<p>选择棋子，放到${team[side]} ${t.at}</p>
      ${btn('pickHero', '添加棋子', 'plus', 'btn soft')}</div>`;
  }
  const h = heroes.get(unit.hero),
    s = stats(h);
  const panel = [
    ['生命', fmt(s.hp[unit.star - 1])],
    ['攻击', s.ad[unit.star - 1]],
    ['攻速', (s.speed_by_star[unit.star - 1] / 100).toFixed(2)],
    ['射程', s.reach],
  ];
  return `<div class="selected-head row spread"><div class="row gap8"><h3>棋子配置</h3><span class="side ${side}">${team[side]} ${t.at}</span></div><div class="row">
    ${tool('replace', '更换棋子并保留装备', 'swap')}${tool('move', '选格移动或交换', 'move')}${tool('remove', '移除棋子', 'trash')}</div></div>
    <div class="row selected-info gap12">${badge(h)}
    <div><h2>${esc(costLabel(h.id))}</h2><div class="muted">${s.cost} 费 · ${s.role}</div></div>
    <div class="seg ranks" role="group" aria-label="星级">${[1, 2, 3].map((n) => btn('rank', n + '星', '', 'seg-item ' + (unit.star === n ? 'active' : ''), n)).join('')}</div></div>
    <div class="stats" title="规则基础面板，未考虑羁绊和装备">${panel.map(([label, v]) => `<div><small>${label}</small><b>${v}</b></div>`).join('')}</div>
    <div class="row spread gear-head"><h4>装备 <span class="muted">${unit.items.length} / 3</span></h4>
    <div class="row gap12">${btn('timedItems', '中途穿装' + (unit.timed_items?.length ? ' · ' + unit.timed_items.length : ''), 'clock', 'text-link')}
    ${unit.items.length < 3 ? btn('pickItem', '添加', 'plus', 'text-link') : ''}</div></div>
    <div class="loadout">${unit.items
      .map(
        (
          id,
          i
        ) => `<div class="gear row"><span class="item-icon i-${itemClasses.indexOf(category(items.get(id)))}">${artTag('item', id, icon('gem', 16))}</span>
      <span>${esc(items.get(id).name)}</span>${tool('unequip', '卸下' + items.get(id).name, 'close', i)}</div>`
      )
      .join('')}
      ${unit.items.length ? '' : btn('pickItem', '选择装备', 'plus', 'empty-gear')}</div>`;
}
function synergy() {
  const side = state.synergySide;
  const rows = [...state.draft[sides.indexOf(side)].traits].sort(
    (a, b) => b.tier - a.tier || b.count - a.count
  );
  const tabs = sides
    .map((s) => btn('synergy', team[s], '', 'seg-item ' + (s === side ? 'active' : ''), s))
    .join('');
  const symbols = ['magic', 'shield', 'note', 'pulse', 'crown', 'grid', 'gem', 'sword'];
  return `<div class="row spread synergy-head"><h3>羁绊 <span class="muted">${rows.filter((t) => t.tier > 0).length} 已激活</span></h3><div class="seg">${tabs}</div></div>
    <div class="scroll trait-list">${
      rows
        .map((tr) => {
          const levels = traits.get(tr.id).thresholds;
          const holders = state.draft[sides.indexOf(side)].members.filter(
            (m) =>
              heroes.get(m.id).traits.includes(tr.id) ||
              m.items.some((id) => items.get(id).trait_id === tr.id)
          );
          const info =
            (tr.count_by_stars ? '按星级累计 · ' : '') + holders.map((m) => costLabel(m.id)).join('、');
          return `<button class="trait-row row ${tr.tier ? 'enabled' : ''}" ${act('filterTrait', tr.id)} title="${esc(info)}">
        <span class="trait-sign">${artTag('trait', tr.id, icon(symbols[tr.id % symbols.length], 16))}</span><span class="trait-count">${tr.count}</span>
        <b>${tr.name}</b><div class="levels">${levels.map((n) => `<span class="${n === tr.tier ? 'hit' : ''}">${n}</span>`).join('')}</div></button>`;
        })
        .join('') || empty('上阵后显示羁绊')
    }</div>`;
}
actions.synergy = (value) => {
  state.synergySide = value;
  $('#synergy').innerHTML = synergy();
};
actions.filterTrait = (value) => {
  const old = state.trait;
  actions.library('hero');
  state.trait = value === old ? '' : value;
  filterLibrary();
  $('#library').scrollIntoView({ block: 'nearest' });
};

function toolbar() {
  return `<div class="heading">
    <div class="row gap12 edit-title">
      <button class="preset-btn row gap8" ${act('preset')} title="切换预设">${esc(state.name)}${icon('down', 20)}</button>
      ${btn('setup', state.request.round + ' 回合  ·  种子 ' + state.request.seed, 'sliders', 'btn plain')}
    </div>
    <div class="row gap8 edit-actions">${btn('pin', state.baseline ? '更新基准' : '设为基准', 'pin', 'btn plain')}
      ${btn('save', '保存方案', 'save')}${btn('optimize', '站位优化', 'magic', 'btn soft')}${btn('simulate', '开始推演', 'play', 'btn primary start')}</div>
    </div>`;
}
function editorPage() {
  return `<div id="toolbar">${toolbar()}</div>
    <div class="workspace editor">
      <aside class="panel library" id="library">${libraryHeader()}</aside>
      <section class="panel stage">
        <div class="stage-tools row spread">
          <div class="row gap8"><span class="emblem opponent">${icon('flag', 15)}</span>
            <b>对方 <span class="team-count" data-side="opponent"></span></b></div>
          <div id="board-buttons" class="row"></div>
        </div>
        <div class="map-zone">${mapFrame(boardGrid(true), '')}</div>
        <div class="stage-tools bottom row spread">
          <div class="row gap8"><span class="emblem board">${icon('flag', 15)}</span><b>我方 <span class="team-count" data-side="board"></span></b></div>
          <span id="board-hint" class="muted"></span></div>
      </section>
      <aside class="panel sidepane">
        <section id="inspector"></section>
        <section id="synergy"></section>
      </aside>
    </div>`;
}
function updateEditor() {
  $('#toolbar').innerHTML = toolbar();
  $('#board-buttons').innerHTML =
    tool('undo', '撤销', 'undo', '', !state.undo.length) +
    tool('redo', '重做', 'redo', '', !state.redo.length) +
    '<span class="rule"></span>' +
    tool('swap', '交换双方', 'swap') +
    tool('mirror', '左右镜像' + team[tiles[state.cell].side], 'mirror') +
    tool('clear', '清空双方', 'trash');
  renderTokens();
  renderLibrary();
  $('#inspector').innerHTML = inspector();
  $('#synergy').innerHTML = synergy();
  $('#version').textContent =
    '· ' + profiles[state.request.profile] + (state.request.kennen_block ? ' · 减伤实验' : '');
}
let drag = null,
  ignoreClick = false;
function stopDrag() {
  drag?.ghost?.remove();
  drag = null;
  $('.drag-over')?.classList.remove('drag-over');
  document.body.classList.remove('dragging');
}
document.addEventListener('pointerdown', (e) => {
  if (state.page !== 'edit' || e.button !== 0 || modal.open || state.busy) return;
  const handle = e.target.closest('.editor .piece, .editor .hero-card');
  if (!handle || (e.pointerType === 'touch' && handle.matches('.hero-card'))) return;
  const isUnit = handle.matches('.piece');
  const value = +handle.dataset.value;
  drag = {
    key: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    value,
    isUnit,
    name: costLabel(isUnit ? unitAt(value).unit.hero : value),
  };
});
document.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.key) return;
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.ghost = document.createElement('span');
    drag.ghost.className = 'ghost';
    drag.ghost.textContent = drag.name;
    document.body.append(drag.ghost);
    document.body.classList.add('dragging');
  }
  drag.ghost.style.transform = `translate(${e.clientX}px,${e.clientY}px) translate(-50%,-50%)`;
  $('.drag-over')?.classList.remove('drag-over');
  document.elementFromPoint(e.clientX, e.clientY)?.closest('.editor [data-cell]')?.classList.add('drag-over');
});
document.addEventListener('pointercancel', stopDrag);
window.addEventListener('blur', stopDrag);
document.addEventListener('pointerup', async (e) => {
  if (!drag || e.pointerId !== drag.key) return;
  const { value, isUnit, ghost } = drag;
  stopDrag();
  if (!ghost) return;
  ignoreClick = true;
  setTimeout(() => (ignoreClick = false), 0);
  const to = document.elementFromPoint(e.clientX, e.clientY)?.closest('.editor [data-cell]');
  if (!to) return;
  const dest = +to.dataset.cell;
  try {
    await (isUnit ? moveUnit(value, dest) : deploy(value, dest));
  } catch (err) {
    fail(err);
  }
});
actions.preset = () =>
  dialog(
    '打开对局预设',
    `<div class="preset-list">${data.presets
      .map(
        (p, i) => `<button class="preset-row" ${act('loadPreset', i)}>
   ${icon('grid', 22)}<span><b>${p.name}</b><small>${p.request.board
     .slice(-2)
     .map((u) => (heroes.has(+u.hero) ? costLabel(+u.hero) : u.hero))
     .join('、')} 对阵 ${p.request.opponent
     .slice(-2)
     .map((u) => (heroes.has(+u.hero) ? costLabel(+u.hero) : u.hero))
     .join('、')}</small></span>${icon('next')}</button>`
      )
      .join('')}</div>`
  );
actions.loadPreset = (value) => {
  const p = data.presets[+value];
  return loadFormation(p.request, p.name);
};
const augName = (a) => formatAugmentLabel(a);
changes.augmentImage = (select) => {
  select.previousElementSibling.innerHTML = artTag('augment', select.value);
};
function sideOptions(side) {
  const r = state.request,
    o = r[side + '_options'],
    tags = side === 'board' ? r.augments : r.opponent_augments;
  const augChoices = Object.fromEntries(
    [...data.augments]
      .sort((a, b) => augName(a).localeCompare(augName(b), 'zh-CN'))
      .map((a) => [a, augName(a)])
  );
  const choice = Object.fromEntries(
    [...new Set(r[side].map((u) => u.hero))].map((id) => [id, costLabel(id)])
  );
  function bias(v) {
    return heroes.get(+v)?.id || data.catalog.heroes.find((h) => h.name === v)?.id;
  }
  return `<section class="setup-team">
    <h3 class="${side}">${team[side]}</h3>
    <div class="row spread"><label>等级 <select id="${side}-level">${Array.from({ length: 12 }, (_, i) => opt(i, i || '默认', o.level)).join('')}</select></label>
    <label><input id="${side}-auto" type="checkbox" ${o.auto_instruments ? 'checked' : ''}> 自动乐器</label></div>
    <h4>强化选择</h4>${[0, 1, 2].map((n) => `<div class="aug-icon-row"><span>${artTag('augment', tags[n])}</span><select data-change="augmentImage" aria-label="${team[side]}强化 ${n + 1}" id="${side}-aug${n}">${opt('', '未选择', tags[n]) + options(augChoices, tags[n])}</select></div>`).join('')}
    <details><summary>特殊羁绊条件</summary>
      ${[
        ['instruments', '乐器格'],
        ['copies', '分身格'],
        ['idol', '雕像'],
        ['spotlight', '聚光灯'],
      ]
        .map(
          ([key, name]) =>
            `<label>${name}<input type="text" id="${side}-${key}" value="${esc([o[key]].flat().join(' '))}" placeholder="${Array.isArray(o[key]) ? 'A1 A2' : 'A1'}"></label>`
        )
        .join('')}
      <label>真实伤害<select id="${side}-true_side">${opt('', '默认', o.true_side) + options({ A: 'A', B: 'B' }, o.true_side)}</select></label>
      ${['first_bias', 'second_bias'].map((key, n) => `<label>本命 ${n + 1}<select id="${side}-${key}">${opt('', '默认', o[key]) + options(choice, bias(o[key]))}</select></label>`).join('')}
      <label><input id="${side}-big_solo" type="checkbox" ${o.big_solo ? 'checked' : ''}> 独奏加成</label>
    </details></section>`;
}
actions.setup = () => {
  const r = state.request;
  const rounds = Array.from({ length: 7 }, (_, i) => [1, 2, 3, 5, 6].map((n) => `${i + 2}-${n}`)).flat();
  dialog(
    '对局设置',
    `<div class="form-grid">
    <label>规则版本<select id="profile">${options(profiles, r.profile)}</select></label>
    <label>回合<select id="round">${rounds.map((n) => opt(n, n, r.round)).join('')}</select></label>
    <label>起始种子<input id="seed" type="number" min="0" max="4294967295" value="${r.seed}"></label>
    <label>直线技能宽度 ‰<input id="width" type="number" min="250" max="3000" value="${r.through_width_permille}"></label>
  </div><div class="setup-grid">${sides.map(sideOptions).join('')}</div>
  <details class="block-study" ${r.kennen_block ? 'open' : ''}><summary>凯南减伤实验 · 国服限定</summary>
    <p class="hint">这两个假设尚未证实，默认都关闭。可用「方案对比」查看各自的影响。</p>
    <label><input type="checkbox" id="star-block" ${r.kennen_block?.use_star_tooltip ? 'checked' : ''}> 二星与三星按展开说明去掉固定 7 点减伤</label>
    <label><input type="checkbox" id="channel-block" ${r.kennen_block?.share_seraphine_channel ? 'checked' : ''}> 萨勒芬妮同次施法的连续伤害只触发一次减伤</label>
  </details>
  <p class="hint">强化按内核标签选择，每方最多三项。特殊条件以本方视角填写，多个位置用空格分隔。历史叠层使用模型默认值。</p>`,
    btn('close', '取消') + btn('applySetup', '应用设置', 'check', 'btn primary'),
    'wide'
  );
};
actions.applySetup = () =>
  edit((r) => {
    r.profile = $('#profile').value;
    r.round = $('#round').value;
    r.seed = numberField('seed', 0, 4294967295, '起始种子');
    r.through_width_permille = numberField('width', 250, 3000, '技能宽度');
    r.kennen_block = {
      use_star_tooltip: $('#star-block').checked,
      share_seraphine_channel: $('#channel-block').checked,
    };
    if (!Object.values(r.kennen_block).some(Boolean)) delete r.kennen_block;
    for (const side of sides) {
      const o = r[side + '_options'],
        v = (key) => document.getElementById(side + '-' + key);
      r[side === 'board' ? 'augments' : 'opponent_augments'] = [0, 1, 2]
        .map((n) => v('aug' + n).value)
        .filter(Boolean);
      o.level = +v('level').value;
      o.auto_instruments = v('auto').checked;
      for (const k of ['instruments', 'copies'])
        o[k] = v(k)
          .value.toUpperCase()
          .split(/[\s,，]+/)
          .filter(Boolean);
      for (const k of ['true_side', 'idol', 'spotlight']) o[k] = v(k).value.trim().toUpperCase() || null;
      for (const k of ['first_bias', 'second_bias']) o[k] = Number(v(k).value) || null;
      o.big_solo = v('big_solo').checked;
    }
  });
