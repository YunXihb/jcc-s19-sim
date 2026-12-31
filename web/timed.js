// Store schedules on placements. Replay only reflects successful applications,
// so a unit that has died before its next change keeps its previous gear.
function gearAt(initial, events) {
  const result = [...initial];
  for (const e of events) {
    if (e.replaces != null) {
      const idx = result.indexOf(e.replaces);
      if (idx >= 0) result.splice(idx, 1);
    }
    result.push(e.item);
  }
  return result;
}
function equipmentText(e) {
  const name = items.get(e.item).name;
  return e.replaces == null ? '装备' + name : items.get(e.replaces).name + '合成' + name;
}
let schedule = [],
  editingEvent = -1;
actions.timedItems = () => {
  const { unit, side, t } = unitAt(state.cell);
  const max = (data.tick_ms * data.max_ticks) / 1000;
  schedule = clone(unit.timed_items || []);
  editingEvent = -1;
  dialog(
    '中途穿装 · ' + heroes.get(unit.hero).name,
    `
    <p class="hint">${team[side]} ${t.at}　开局装备 · ${esc(unit.items.map((i) => items.get(i).name).join('、') || '无')}</p>
    <div id="schedule"></div>
    <div class="timed-editor">
      <label class="stack">第几秒<input aria-label="穿装秒数" type="number" id="equip-sec" data-input="equipTime" min="0.001" max="${max}" step="0.001" value="1.5"></label>
      <label class="stack">穿戴装备<select id="equip-gear" data-change="equipGear">${data.timed_items.map((c) => opt(c.item, items.get(c.item).name, 1002)).join('')}</select></label>
      <label class="stack">合成方式<select id="equip-part"></select></label>
    </div>
    <div class="row spread gap8"><small id="equip-preview"></small>${btn('addEquipEvent', '加入时间线', 'plus', 'btn soft')}</div>
    <p class="hint">从开战开始计时，按 ${data.tick_ms} 毫秒向上取整。仅支持下拉框中的装备，合成时需指定已穿戴的散件。棋子提前阵亡或对局结束后不会再穿装。</p>`,
    btn('close', '取消') + btn('applyEquipEvents', '保存时间线', 'save', 'btn primary')
  );
  drawSchedule();
};
function equipTime() {
  const s = numberField('equip-sec', 0.001, (data.max_ticks * data.tick_ms) / 1000, '穿装秒数', false, false);
  if (Math.abs(s * 1000 - Math.round(s * 1000)) > 1e-6) throw Error('时间最多保留三位小数');
  return Math.round(s * 1000);
}
function previewEquip() {
  const time = +$('#equip-sec').value;
  const at = Math.round(time * 1000);
  const selected = data.timed_items.find((row) => row.item === +$('#equip-gear').value);
  const equipped = gearAt(
    unitAt(state.cell).unit.items,
    schedule.filter(
      (e, i) =>
        i !== editingEvent && (e.at_ms < at || (e.at_ms === at && (editingEvent < 0 || i < editingEvent)))
    )
  );
  const parts = selected.parts.filter((id) => equipped.includes(id));
  const select = $('#equip-part');
  select.innerHTML =
    opt('', '直接装备', '') + parts.map((id) => opt(id, '使用' + items.get(id).name, parts[0])).join('');
  select.disabled = !parts.length;
  $('#equip-preview').textContent =
    at > 0 && at <= data.tick_ms * data.max_ticks
      ? '预计生效 · ' + secs(Math.ceil(at / data.tick_ms) * data.tick_ms)
      : '请输入有效的时间';
}
inputs.equipTime = changes.equipGear = previewEquip;
function drawSchedule() {
  $('[data-act="addEquipEvent"]', modal).innerHTML =
    icon(editingEvent < 0 ? 'plus' : 'save') +
    (editingEvent < 0 ? '加入时间线' : '更新第 ' + (editingEvent + 1) + ' 条');
  $('#schedule').innerHTML =
    schedule
      .map(
        (e, i) => `<div class="row spread gap8">
      <span><b>${e.at_ms / 1000} s</b>　${esc(equipmentText(e))}</span>
      <div class="row gap8">${btn('changeEquipEvent', '编辑', '', 'text-link', i)}${tool('removeEquipEvent', '移除第 ' + (i + 1) + ' 次穿装', 'trash', i)}</div>
    </div>`
      )
      .join('') || '<p class="hint">尚未安排穿装</p>';
  previewEquip();
}
actions.changeEquipEvent = (i) => {
  editingEvent = +i;
  const e = schedule[editingEvent];
  $('#equip-sec').value = e.at_ms / 1000;
  $('#equip-gear').value = e.item;
  drawSchedule();
  $('#equip-part').value = e.replaces ?? '';
  $('#equip-sec').focus();
};
actions.removeEquipEvent = (i) => {
  schedule.splice(+i, 1);
  editingEvent = -1;
  drawSchedule();
};
actions.addEquipEvent = () => {
  const at_ms = equipTime();
  const item = +$('#equip-gear').value;
  const replaces = +$('#equip-part').value;
  const next = [...schedule];
  next[editingEvent < 0 ? next.length : editingEvent] = { at_ms, item, ...(replaces ? { replaces } : {}) };
  next.sort((a, b) => a.at_ms - b.at_ms);
  // Three slots and at most one component-to-item step per slot.
  if (next.length > 6) throw Error('请先移除多余的穿装记录');
  schedule = next;
  editingEvent = -1;
  drawSchedule();
};
actions.applyEquipEvents = () =>
  changeUnit((u) => {
    if (editingEvent >= 0) throw Error('请先更新正在编辑的穿装记录');
    if (schedule.length) u.timed_items = clone(schedule);
    else delete u.timed_items;
  });
