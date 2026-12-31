// A linked replay is valid only for this particular local video, marked
// start and confirmed case. The object URL is never part of a saved request.
function linkedSource() {
  if (!videoSource() || !evidence.report || evidence.start == null) return null;
  const end = Math.floor(evidence.node.duration * 1000);
  if (!Number.isFinite(end) || end <= evidence.start) return null;
  return {
    url: evidence.url,
    report: evidence.report,
    start: evidence.start,
    available: end - evidence.start,
    duration: evidence.report.actual.duration_ms,
  };
}

actions.playLinked = () => {
  const link = linkedSource();
  if (!link) throw Error('请先打开对应录像并标记开战时间');
  const ms = offset();
  return loadReplay(clone(state.metrics.request), state.metrics.label, false, null, null, { ...link, ms });
};

function resetTimeline(link, initialFrame = 0) {
  player.link = link;
  player.timeline = playbackTimeline(state.report.opening.tick_ms, caps(), link);
  setCursor(link ? player.timeline.fromVideo(link.ms) : initialFrame);
}
function setCursor(tick) {
  const { cursor, frame, elapsed, videoMs } = player.timeline.position(tick);
  Object.assign(player, { cursor, frame, elapsed, videoMs });
}
function checkReference() {
  const link = player.link;
  if (!link) return;
  if (link.url !== evidence.url || link.start !== evidence.start || link.report !== evidence.report)
    resetTimeline(null, player.frame);
}
function peakReadings() {
  const peaks = new Map();
  for (const p of player.link.report.health ?? []) {
    if (p.at_ms > player.timeline.videoEnd) continue;
    const best = peaks.get(p.actor);
    if (!best || Math.abs(p.error_pp) > Math.abs(best.error_pp)) peaks.set(p.actor, p);
  }
  return [...peaks.values()];
}
function referencePanel() {
  const link = player.link;
  if (!link) return '';
  const peaks = peakReadings();
  const note =
    link.duration == null
      ? '实战结束未知，按模拟时长播放'
      : link.duration > link.available
        ? '片段提前结束'
        : '实战 ' + secs(link.duration);
  return `<section class="movie-panel">
      <div class="row spread gap8"><h3>实战录像</h3><small id="movie-clock"></small></div>
      <video id="movie" playsinline muted preload="auto" aria-label="同步播放的本机原片"></video>
      <small>${note} · 模拟 ${secs(player.timeline.simEnd)}</small>
      ${
        peaks.length
          ? `<div class="row wrap gap8 peak-row"><small>最大偏差</small>
        ${peaks.map((p) => btn('peakReading', player.actors[p.actor].name + ' ' + p.at_ms / 1000 + ' s', 'target', 'text-link', p.actor)).join('')}</div>`
          : ''
      }
      <div id="movie-note" class="hint"></div>
    </section>`;
}
actions.peakReading = (v) => {
  const peak = peakReadings().find((p) => p.actor === +v);
  if (!peak) return;
  actions.focusActor(peak.actor);
  seek(peak.tick);
};
function drawLinked() {
  if (!player.link) return;
  const { actual, health } = player.link.report;
  $('#movie-clock').textContent = '片段 ' + atTime(player.videoMs);
  const point = health?.find((p) => p.tick === player.cursor && p.actor === player.focus);
  const label = $('#movie-note');
  if (point) {
    const actor = currentSnapshot().actors[player.focus];
    const pct = (100 * actor.hp) / Math.max(1, actor.max_hp);
    label.textContent =
      player.actors[point.actor].name +
      '　估读 ' +
      hpText(point.observed_pct) +
      '　这局 ' +
      hpText(pct) +
      '　均值 ' +
      hpText(point.mean_pct);
  } else if (player.elapsed >= player.timeline.videoEnd) {
    label.textContent =
      player.timeline.videoEnd === actual.duration_ms
        ? '实战已结束 · ' + outcomes[actual.outcome]
        : '已到选取的片段末尾';
  } else if (player.elapsed >= player.timeline.simEnd) {
    label.textContent = '模拟已结束，棋盘保持终局';
  } else {
    label.textContent = '按开战时间对齐，较早结束的一侧停在终局';
  }
}
function mountLinked() {
  const movie = $('#movie');
  if (!movie) return;
  movie.muted = true;
  movie.addEventListener(
    'loadedmetadata',
    () => {
      if (movie.isConnected) positionMovie();
    },
    { once: true }
  );
  movie.addEventListener('error', () => {
    if (!movie.isConnected) return;
    pause();
    notify('无法解码本机片段，请返回实战对照检查视频', true);
  });
  movie.src = player.link.url;
}
function positionMovie() {
  const movie = $('#movie');
  if (!movie || !player.link || movie.readyState < 1) return;
  const target = player.videoMs / 1000;
  if (Math.abs(movie.currentTime - target) > 0.001) movie.currentTime = target;
}
function startMovie() {
  const movie = $('#movie');
  if (!movie || player.elapsed >= player.timeline.videoEnd) return;
  positionMovie();
  movie.playbackRate = player.speed;
  movie.play().catch((err) => {
    if (!movie.isConnected || !player.active || err.name === 'AbortError') return;
    pause();
    notify('录像未能播放，请检查视频格式或使用逐帧查看', true);
  });
}
// While it is playing the video clock governs the simulation, so a slow
// decoder or a seek never causes the board to race ahead of the recording.
function elapsedPlayback(now) {
  const movie = $('#movie');
  if (movie && player.base < player.timeline.videoEnd) {
    const played = movie.currentTime * 1000 - player.link.start;
    const stop = player.timeline.videoEnd;
    if (!movie.ended && played < stop) return Math.max(player.base, played);
    movie.pause();
    movie.currentTime = (player.link.start + stop) / 1000;
    player.anchor = now;
    player.base = stop;
  }
  return player.base + (now - player.anchor) * player.speed;
}
actions.backToActual = async () => {
  pause();
  if (player.link && player.link.url === evidence.url) {
    await seekRecording(evidence.node, player.videoMs);
  }
  await go('actual');
};
