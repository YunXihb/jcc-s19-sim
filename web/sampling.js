// Use the recorded samples or a separate silent decoder without moving the playhead.
// The user must review the selection before any points join the current case.
function traceStart() {
  if (evidence.start != null) return evidence.start;
  const r = state.metrics?.recording;
  const clip = r && data.observations.clips[r.clip];
  if (clip && scan.report?.file === clip.file && !r.estimated_start) return r.start_ms;
  return null;
}
function traceAvailable() {
  const start = traceStart();
  return start != null && (videoSource() || scan.report?.frames?.some((f) => f.time === start));
}
actions.sampleTrace = () => {
  if (!state.metrics || !traceAvailable()) throw Error('请先标记开战位置');
  const units = allUnits(state.metrics.batch.opening);
  const possible = traceRoster(units);
  if (!possible.length) throw Error('同侧有多个相同星级的棋子，请逐帧确认对应的血条');
  const start = traceStart();
  const r = scan.report?.rounds.find((r) => r.start === start);
  const saved = r && scan.report?.frames?.filter((f) => f.time >= start && f.time <= start + 45000);
  const stop = r?.end ?? r?.end_range_ms?.[0] ?? Infinity;
  const max = Math.floor(
    Math.min(
      videoSource() ? evidence.node.duration * 1000 - start - 40 : saved?.at(-1)?.time - start,
      stop - start,
      data.max_ticks * data.tick_ms,
      evidence.duration ? +evidence.duration * 1000 : Infinity
    ) / 1000
  );
  if (!(max >= 1)) throw Error('可读时长不足 1 秒，请核对开战标记及实战时长');
  const source = measurementSource(start);
  const mismatch =
    evidence.source &&
    source !== evidence.source &&
    !(
      evidence.source === 'case' &&
      state.metrics.recording &&
      start === state.metrics.recording.start_ms &&
      data.observations.clips[state.metrics.recording.clip].file === scan.report?.file
    );
  dialog(
    '连续读血条',
    `<p>从开战画面起每秒 1 帧。只采样双方血条都可见、且同阵营同星级只有一枚的棋子。视角切换、护盾与召唤物可能影响估读。</p>
    <p class="hint">开战于 ${atTime(start)} · 可采样 ${possible.map((u) => esc(actorLabel(u))).join('、')}</p>
    <label class="stack">读到开战后第几秒<input id="trace-seconds" type="number" min="1" max="${max}" value="${evidence.duration || r ? max : Math.min(max, 20)}"></label>
    ${saved?.length ? '<label class="row gap8"><input type="checkbox" id="trace-reuse" checked ' + (videoSource() ? '' : 'disabled') + '>使用扫描文件里的逐秒读数</label>' : ''}
    ${mismatch ? '<label class="row gap8 review-note"><input type="checkbox" id="confirm-round">已核对开战位置和当前实测数据来自同一回合</label>' : ''}
    <p class="hint">先预览再确认，已有的同帧记录将保留，缺失点不会补零。</p>`,
    btn('close', '取消') + btn('collectTrace', '读取候选', 'target', 'btn primary'),
    'narrow'
  );
  actions.collectTrace = async () => {
    if (mismatch && !$('#confirm-round').checked) throw Error('请先确认是同一回合');
    const seconds = numberField('trace-seconds', 1, max, '采样时长');
    if ($('#trace-reuse')?.checked) {
      const samples = traceSamples(units, saved, {
        stage: state.metrics.request.round,
        start,
        end: start + seconds * 1000,
      });
      return reviewTrace(samples, units, source);
    }
    if (!videoSource()) throw Error('请打开同名录像后再取帧');
    const controller = new AbortController(),
      { signal } = controller;
    const request = state.metrics.request;
    const file = evidence.url;
    const node = document.createElement('video');
    node.muted = true;
    node.playsInline = true;
    dialog(
      '正在读取血条',
      `<progress id="trace-progress" value="0" max="${seconds + 1}"></progress>
    <p class="hint">按下 Esc 或停止可取消，本次读取不改变录像位置。</p>`,
      btn('close', '停止', 'close'),
      'narrow'
    );
    const progress = $('#trace-progress');
    const stopRead = () => controller.abort();
    modal.addEventListener('close', stopRead, { once: true });
    try {
      const ready = mediaReady(node, 'loadeddata', signal);
      node.src = file;
      await ready;
      const read = decoder(node),
        frames = [];
      for (let i = 0; i <= seconds; i++) {
        if (!progress.isConnected || file !== evidence.url) return;
        const t = start + 1000 * i;
        await seekRecording(node, t, signal);
        frames.push(Vision.analyze(read(), t));
        progress.value = i + 1;
      }
      if (!progress.isConnected || !modal.open || file !== evidence.url || request !== state.metrics?.request)
        return;
      const readings = traceSamples(units, frames, {
        stage: request.round,
        start,
        end: start + seconds * 1000,
      });
      reviewTrace(readings, units, source);
    } catch (err) {
      if (err.name !== 'AbortError') throw err;
    } finally {
      modal.removeEventListener('close', stopRead);
      node.removeAttribute('src');
      node.load();
    }
  };
};

function reviewTrace(readings, units, source) {
  const have = new Set(evidence.health.map((p) => p.actor + '/' + Math.round(p.at_ms / data.tick_ms)));
  const exists = (p) => have.has(p.actor + '/' + Math.round(p.at_ms / data.tick_ms));
  const count = readings.filter((r) => !exists(r.point)).length;
  if (!readings.length) {
    dialog(
      '未找到可用血条',
      '<p>请检查回合、棋子星级、开战时间和遮挡情况。可以改用「读取当前血条」手动确认。</p>',
      btn('close', '返回'),
      'narrow'
    );
    return;
  }
  const changesInGear = slotIncreases(readings)
    .map((c) => {
      const m = units[c.actor],
        label = m.name + ' ' + c.start / 1000 + '–' + c.end / 1000 + ' s · ' + c.from + ' → ' + c.to + ' 件';
      return btn('viewTracePoint', label, 'film', 'text-link', c.index);
    })
    .join('');
  const rows = readings
    .map(
      ({ point: p }, i) => `<div class="row spread gap8">
    <label class="row gap8"><input type="checkbox" name="trace-keep" value="${i}" ${exists(p) ? 'disabled' : 'checked'}>${esc(actorLabel(units[p.actor]))}</label>
    ${btn('viewTracePoint', p.at_ms / 1000 + ' s · ' + hpText(p.percent), 'film', 'text-link', i)}</div>`
    )
    .join('');
  dialog(
    '核对连续血条',
    `<div class="read-grid trace-grid"><aside><div id="review-media"></div>
    <p id="trace-label"></p>
    ${changesInGear ? `<div class="gear-proof"><h4>疑似穿装</h4>${changesInGear}<small>两个连续时点装备槽增多。请核对原画面，不会自动修改战前阵容。</small></div>` : ''}
    <p class="hint">${videoSource() ? '点击秒数核对方框标记的血条。' : '打开同名录像可核对画面。'}取消勾选有疑问的读数。灰色项在这一帧已有手动或导入记录。</p>
    <p class="hint">共 ${readings.length} 个候选，可新增 ${count} 个。</p></aside>
    <div class="trace-list scroll">${count ? '<label class="row gap8"><input id="trace-toggle" type="checkbox" checked data-change="allTrace">全选可新增读数</label>' : ''}${rows}</div>
  </div>`,
    btn('close', count ? '取消' : '返回') +
      (count ? btn('addTrace', '加入选中读数', 'check', 'btn primary') : ''),
    'detect-dialog'
  );
  changes.allTrace = (el) => {
    for (const box of $$('input[name="trace-keep"]:enabled')) box.checked = el.checked;
  };
  actions.viewTracePoint = (v) => {
    const sample = readings[+v],
      p = sample.point;
    $('#review-media').replaceChildren();
    $('#trace-label').textContent =
      actorLabel(units[p.actor]) + ' · ' + p.at_ms / 1000 + ' s · ' + hpText(p.percent);
    showCapturePreview({ ...sample, still: true }, sample.time, [sample.bar], null);
    for (const el of $$('.trace-grid button[data-act="viewTracePoint"]'))
      el.classList.toggle('selected', el.dataset.value === String(v));
  };
  actions.addTrace = () => {
    const chosen = $$('input[name="trace-keep"]:enabled:checked').map((el) => readings[+el.value].point);
    if (!chosen.length) throw Error('还没有选中新读数');
    evidence.health.push(...chosen);
    evidence.health.sort((a, b) => a.actor - b.actor || a.at_ms - b.at_ms);
    evidence.source = source;
    modal.close();
    invalidateAssessment();
    drawHealthPoints();
    notify('已加入 ' + chosen.length + ' 个读数，重新对比可查看曲线');
  };
  actions.viewTracePoint(0);
}
