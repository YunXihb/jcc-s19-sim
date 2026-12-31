// Human-reviewed labels are separate from the simulation requests. A source
// link opens only on explicit navigation. Video never travels through the API.
const localClips = new Map();
actions.linkClips = () => $('#archive-input').click();
changes.archiveFiles = (el) => {
  const files = Array.from(el.files);
  el.value = '';
  if (files.length) associateClips(files);
};
function associateClips(files) {
  const expected = new Set(Object.values(data.observations.clips).map((c) => c.file));
  const valid = files.filter((f) => expected.has(f.name) && f.size);
  if (!valid.length) throw Error('未找到同名片段。请选取索引中的 MP4，例如 cola-H.mp4');
  for (const f of valid) localClips.set(f.name, f);
  actions.observations();
  if (valid.length < files.length) {
    fail(Error(`已关联 ${valid.length} 段，跳过 ${files.length - valid.length} 个空文件或未匹配的片段`));
  }
}
actions.unlinkClips = () => {
  localClips.clear();
  actions.observations();
};
async function locateObservation(r, useArchive = true) {
  const clip = data.observations.clips[r.clip],
    local = localClips.get(clip.file);
  if (useArchive && local) {
    try {
      await openLocalMedia(local, clip);
    } catch (error) {
      localClips.delete(clip.file);
      throw error;
    }
  }
  if (!videoSource() || evidence.name !== clip.file) return;
  const node = evidence.node;
  if (node.readyState < 1) await mediaReady(node, 'loadedmetadata');
  if (node !== evidence.node) return;
  if (Math.abs(node.duration - clip.seconds) > 2) {
    localClips.delete(clip.file);
    release();
    renderActual();
    throw Error('片段时长与实战索引不一致，已取消关联。请确认所选文件的剪辑范围。');
  }
  await seekRecording(node, r.start_ms);
  if (node !== evidence.node) return;
  evidence.start = r.estimated_start ? null : r.start_ms;
  if (evidence.source) evidence.source = measurementSource(r.start_ms);
  drawMarks();
  drawAssessment();
  $('#media-host').scrollIntoView({ block: 'nearest' });
}
actions.localRound = (v) => {
  const r = data.observations.rounds[+v];
  const load = () =>
    task(async () => {
      if (modal.open) modal.close();
      state.metrics = null;
      clearEvidence();
      await go('actual');
      await locateObservation(r);
    });
  if (state.metrics && (evidence.rows.length || evidence.health.length || evidence.outcome)) {
    return ask(
      '切换实战回合',
      '会清除当前的未保存实测输入。已保存的记录和编辑器里的阵容会保留。',
      '打开片段',
      load
    );
  }
  return load();
};
function clipLink(item) {
  const archive = data.observations;
  const clip = archive.clips[item.clip];
  const source = archive.sources.find((s) => s.id === clip.source);
  const at = clip.offset_s + Math.floor(item.start_ms / 1000);
  return `<a class="source-link" target="_blank" rel="noreferrer noopener" href="${esc(source.url)}?t=${Math.max(at - 3, 0)}">${esc(source.label)}<small>原片 ${atTime(at * 1000).split('.')[0]} ↗</small></a>`;
}
const timedName = '可乐 12 月 6 日 · 2-1 中途穿装';
function gearEvidence(recording, members) {
  if (!recording?.gear_frames?.length) return '';
  const clip = data.observations.clips[recording.clip];
  const linked = videoSource() && evidence.name === clip.file;
  const source = data.observations.sources.find((s) => s.id === clip.source);
  const rows = recording.gear_frames
    .map((g, i) => {
      const label = members[g.actor].name + ' · ' + g.item;
      const moment = g.effective_ms == null ? '开战前' : '约 ' + g.effective_ms / 1000 + ' s 穿装';
      const button = linked
        ? btn('inspectGear', label, 'film', 'text-link', i)
        : `<a class="source-link" target="_blank" rel="noreferrer noopener" href="${esc(source.url)}?t=${clip.offset_s + Math.floor(g.at_ms / 1000) - 1}">${esc(label)} ↗</a>`;
      return `<div class="row spread gap8 wrap">${button}<small>${moment} · 片段 ${atTime(g.at_ms)}</small></div>`;
    })
    .join('');
  return `<section class="gear-proof"><h4>装备提示画面</h4>${rows}<small>${linked ? '点击装备名定位到原画面。' : '点击装备名在 B 站打开对应片段。'}提示出现和实际穿戴有时间差。</small></section>`;
}
actions.inspectGear = async (v) => {
  const r = state.metrics?.recording,
    g = r?.gear_frames?.[+v];
  if (!g || !videoSource() || evidence.name !== data.observations.clips[r.clip].file) return;
  const node = evidence.node;
  await seekRecording(node, g.at_ms);
  if (node !== evidence.node) return;
  $('#media-host').scrollIntoView({ block: 'center' });
  notify(g.item + ' · 片段 ' + atTime(g.at_ms));
};
function observedCases() {
  return { cases: [...data.observed_set.cases, { name: timedName, payload: data.timed_case }] };
}
actions.observations = () => {
  const { rounds, sources, clips } = data.observations;
  const count = rounds.filter((r) => r.outcome).length,
    scores = rounds.flatMap((r) => r.damage).length;
  const rank = (r) => (r.timed_case ? 0 : r.case != null ? 1 : 2);
  const entries = [...rounds].sort((a, b) => rank(a) - rank(b));
  dialog(
    '实战样本',
    `<div class="row spread observation-result">
 <div><small>独立回合</small><b>${rounds.length}</b></div>
 <div><small>已知胜负</small><b>${count}</b></div>
 <div><small>伤害读数</small><b>${scores}</b></div>
 <div><small>可复测回合</small><b>${observedCases().cases.length}</b></div>
 </div>
 <p class="hint">来自 ${sources.length} 场公开录播的 ${Object.keys(clips).length} 个片段，含 1 段等待大厅用于排查误报。点击时间可在 B 站查看原片。胜负与伤害已人工核对，回合时长按画面估算。</p>
 <div class="row wrap gap8"><input id="archive-input" type="file" accept="video/mp4" multiple hidden data-change="archiveFiles">
 ${btn('linkClips', '关联本地片段', 'folder', 'btn soft')}${localClips.size ? btn('unlinkClips', '取消关联', 'close', 'text-link') : ''}
 <small>${localClips.size ? '本页已关联 ' + localClips.size + ' 段，复测时自动定位' : '拖入单个文件直接打开，拖入多个同名 MP4 批量关联'}</small></div>
 <p class="review-note">批量复测含 ${data.observed_set.cases.length} 局开局推演和 1 局中途穿装复盘。对手、装备和强化有缺失，录播可能跨版本。${rounds.filter((r) => clips[r.clip].holdout).length} 局提前标注了回合与胜负，用于检查录像识别。</p>
 <div class="archive-list">${entries
   .map(
     (r) => `<section>
 <div class="row gap8"><div>${clipLink(r)}<small>${esc(clips[r.clip].file)}${localClips.has(clips[r.clip].file) ? ' · 已关联' : ''}</small></div><b>${esc(r.stage)}</b></div>
 <div><div class="row gap8"><b class="${r.outcome || 'muted'}">${outcomes[r.outcome] || '未知'}</b>
 <span>${r.end_ms == null || r.estimated_start ? '时长未知' : secs(r.end_ms - r.start_ms)}</span></div>
 <small>${esc(r.note)}</small></div>
 <div class="numeric-readings"><small>结算伤害</small><b>${r.damage.map(fmt).join(' / ') || '—'}</b></div>
 ${r.timed_case ? btn('openTimed', '穿装复盘', 'clock', 'btn soft') : r.case != null ? btn('openObserved', '单局复测', 'play', 'btn soft', r.case) : localClips.has(clips[r.clip].file) ? btn('localRound', '打开片段', 'film', 'btn', rounds.indexOf(r)) : '<small>仅作观察</small>'}
 </section>`
   )
   .join('')}</div>`,
    btn('exportObservationIndex', '导出观测', 'download', 'btn plain') +
      btn('exportObserved', '导出案例', 'download') +
      btn('testObserved', '批量复测', 'play', 'btn primary'),
    'archive-dialog'
  );
};
actions.openObserved = (index) => {
  const sample = data.observed_set.cases[+index];
  return importCase(
    sample.payload,
    sample.name,
    data.observations.rounds.find((r) => r.case === +index)
  );
};
actions.openTimed = () =>
  importCase(
    data.timed_case,
    timedName,
    data.observations.rounds.find((r) => r.timed_case)
  );
actions.exportObserved = () => download('实战复测集', observedCases());
actions.exportObservationIndex = () => download('录播观测', data.observations);
actions.testObserved = () => runCaseSet(observedCases(), true);
actions.editFrozen = () => loadFormation(state.metrics.request, state.metrics.label);
actions.replayFrozen = () => loadReplay(clone(state.metrics.request), state.metrics.label, false);
const fieldNames = {
  hp: '生命值',
  ad: '攻击力',
  speed: '攻击速度',
  armor: '护甲',
  resist: '魔抗',
  start: '初始法力',
  cap: '法力上限',
  reach: '攻击距离',
  power: '技能数值',
  shield: '护盾',
  heal: '治疗',
  amp: '伤害增幅 (%)',
  crit: '暴击率 (%)',
  crit_extra: '暴击倍率 (%)',
  vamp: '全能吸血 (%)',
};
const effectNames = {
  kennen_block_base: [4, '格挡固定值 · 默认'],
  kennen_block_ap: [4, '格挡法强系数'],
  kennen_expanded_base: [4, '格挡固定值 · 分星说明'],
  neeko_ribbon: [7, '缎带'],
  ziggs_passive: [13, '被动'],
  ashe_arrow: [16, '箭矢'],
  camille_ad: [17, '物理系数'],
  ezreal_ad: [18, '物理系数'],
  ezreal_ap: [18, '法术系数'],
  jax_edm: [21, '电子舞曲'],
  seraphine_main: [31, '主要伤害'],
  seraphine_note: [31, '音符'],
  tristana_bomb: [32, '炸弹'],
  briar_slash: [36, '斩击'],
  syndra_secondary: [46, '次要伤害'],
  alune_shared: [51, '分摊伤害'],
  jinx_ad: [56, '物理系数'],
  shyvana_dragon_hp: [61, '变身生命'],
  aphelios_ad: [73, '物理系数'],
  mundo_flat: [74, '基础治疗'],
  mordekaiser_main: [79, '主要伤害'],
  mordekaiser_other: [79, '次要伤害'],
  nidalee_cat: [80, '猛扑'],
  nidalee_heal: [80, '治疗'],
  nidalee_spear: [80, '投枪'],
  pyke_main: [82, '主要伤害'],
  pyke_other: [82, '次要伤害'],
  tf_card: [86, '卡牌'],
  baron_minion_hit: [90, '衍生单位伤害'],
  smeech_circle: [92, '范围伤害'],
  smeech_strikes: [92, '攻击伤害'],
  ekko_rewind_pct: [38, '回溯比例 (%)'],
  evelynn_pen: [39, '魔抗穿透 (%)'],
  yone_magic_pen: [67, '魔抗穿透 (%)'],
  yuumi_burst_pct: [69, '层数比例 (%)'],
  mundo_pct: [74, '最大生命 (%)'],
  nidalee_gain: [80, '猛扑增幅 (%)'],
  rakan_feathers: [91, '羽毛数量'],
  vi_punches: [87, '猛击段数'],
  tristana_final_pct: [32, '最终伤害 (%)'],
  bodyguard_six_personal: [353, '6 护卫 · 护甲'],
  ensemble_five_bonus: [355, '5 合奏 · 加成 (%)'],
  hitmaker_four_ad: [358, '4 音乐制作人 · 物理 (%)'],
  swiftstriker_five_stack: [363, '5 迅击鼓手 · 每层 (%)'],
  heartsteel_seven_extra: [504, '7 心之钢 · 额外 (%)'],
  kda_shield_pct: [507, '护盾比例 (%)'],
  disco_cast_number: [518, '触发施法次数'],
  garen_synth_pct: [532, '盖伦 · 生命 (%)'],
  jazz_member_extra: [506, '成员额外 (%)'],
  arcanist_team: [352, '全队法术 (%)'],
  arcanist_member: [352, '法师法术 (%)'],
  adaptive_tank: [2024, '坦克双抗'],
  adaptive_radiant_tank: [2078, '坦克双抗'],
  dragon_claw_hp_pct: [2031, '生命加成 (%)'],
  randuins_aura: [6020, '光环双抗'],
  gambler_drop_pct: [6065, '掉落概率 (%)'],
  forbidden_idol_pct: [6076, '护盾转化 (%)'],
  blighting_jewel_shred: [6083, '魔抗削减'],
  lich_bane_base: [6086, '基础额外伤害'],
  aegis_of_dawn_heal_pct: [6092, '护甲转治疗 (%)'],
  horn_extra_mana: [9481, '额外法力消耗'],
  violin: [55, '提琴'],
  fourth_ad: [55, '第四次 · 物理'],
  fourth_ap: [55, '第四次 · 法术'],
};

function auditRows() {
  const c = data.calibration,
    rows = [];
  for (const [field, group] of [
    ['patches', '基础面板'],
    ['speed_patches', '分星攻速'],
    ['skill_patches', '技能数值'],
    ['item_patches', '装备属性'],
  ]) {
    for (const p of c[field]) {
      const gear = field === 'item_patches',
        entity = gear ? data.catalog.items.find((it) => it.tag === p.tag) : data.catalog.heroes[p.key];
      const ranked =
        field === 'speed_patches' || field === 'skill_patches' || (['hp', 'ad'].includes(p.field) && !gear);
      const value = (n) => (!gear && p.field === 'speed' ? (n / 100).toFixed(2) : n);
      const label = fieldNames[p.field] + (gear && p.field === 'speed' ? ' (%)' : '');
      rows.push([
        entity.name,
        group,
        (ranked ? String(p.index + 1) + ' 星 · ' : '') + label,
        value(p.old),
        value(p.value),
        p.apply === false ? '保留计数器' : '已应用',
      ]);
    }
  }
  for (const [key, n] of Object.entries({
    ...c.mechanics,
    violin: c.violin,
    fourth_ad: c.fourth_ad,
    fourth_ap: c.fourth_ap,
  })) {
    const [id, label] = effectNames[key];
    const entity = id < 100 ? data.catalog.heroes[id] : id < 1000 ? traits.get(id) : items.get(id);
    rows.push([
      entity.name,
      '机制参数',
      label,
      '—',
      Array.isArray(n) ? n.join(' / ') : n,
      key === 'kennen_expanded_base' ? '仅实验' : '读取图鉴',
    ]);
  }
  return rows;
}
function renderAuditTable() {
  const q = $('#audit-search').value.trim().toLowerCase(),
    group = $('#audit-group').value;
  const rows = auditRows().filter(
    (r) => (!group || group === r[1]) && (!q || r.join(' ').toLowerCase().includes(q))
  );
  $('#audit-count').textContent = rows.length + ' 条';
  $('#audit-table').innerHTML =
    rows
      .map(
        (r) =>
          `<tr>${r.map((v, i) => `<td class="${i === 5 && v === '保留计数器' ? 'opponent' : ''}">${esc(v)}</td>`).join('')}</tr>`
      )
      .join('') || '<tr><td colspan="6">没有相符的校准记录</td></tr>';
  labelMetrics(modal);
}
inputs.auditSearch = changes.auditGroup = renderAuditTable;
actions.audit = () => {
  const c = data.calibration;
  dialog(
    '国服 19.4 · 数值校准',
    `<p>比对腾讯图鉴快照与 TFT 19.1C 内核。${data.catalog.heroes.length} 个形态按一至三星核对，${data.catalog.items.length} 件装备逐项检查基础属性。技能与羁绊仅覆盖下表列出的参数。</p>
 <p class="review-note">图鉴可核对数值。索敌、位移路径、施法时序和部分叠加方式仍需录像验证。烬与史密奇的特殊计数器保留内核值。</p>
 <div class="audit-controls"><input type="search" id="audit-search" aria-label="搜索校准记录" placeholder="搜索棋子、装备、羁绊或字段" data-input="auditSearch">
 <select id="audit-group" aria-label="校准类别" data-change="auditGroup">${opt('', '全部类别', '') + ['基础面板', '分星攻速', '技能数值', '装备属性', '机制参数'].map((g) => opt(g, g, '')).join('')}</select><small id="audit-count"></small></div>
 <div class="table-scroll audit-scroll"><table class="mobile-facts"><thead><tr><th>名称</th><th>类别</th><th>项目</th><th>原值</th><th>图鉴值</th><th>处理</th></tr></thead>
 <tbody id="audit-table"></tbody></table></div>
 <p class="hint">机制参数按星级或羁绊档位排列，共 ${Object.keys(c.mechanics).length} 组和烬的 3 组独立参数。部分技能已换算为模型使用的总量，如三星蔚为 40 次 × 8,000。此处不代表实战精度。</p>`,
    btn('observations', '实战样本', 'film') + btn('exportAudit', '导出参数', 'download', 'btn primary'),
    'archive-dialog'
  );
  renderAuditTable();
};
actions.exportAudit = () => download('校准数据-19.4', { profile: 'jcc-19.4', ...data.calibration });
