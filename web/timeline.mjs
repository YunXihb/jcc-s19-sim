// Simulation snapshots stay on integer ticks. Video timestamps are absolute
// milliseconds. Whichever finishes first holds its last frame without stretching.
export function playbackTimeline(tickMs, lastFrame, reference = null) {
  const simEnd = tickMs * lastFrame;
  const start = reference?.start ?? 0;
  const measured = reference?.duration ?? simEnd;
  const videoEnd = reference ? Math.min(measured, Math.max(0, reference.available)) : 0;
  const end = Math.max(simEnd, videoEnd);
  const last = Math.ceil(end / tickMs);
  function position(tick) {
    const cursor = Math.max(0, Math.min(last, Math.round(tick)));
    const elapsed = Math.min(end, cursor * tickMs);
    return {
      cursor,
      frame: Math.min(cursor, lastFrame),
      elapsed,
      videoMs: reference ? start + Math.min(elapsed, videoEnd) : null,
    };
  }
  function fromVideo(ms) {
    return ms < start || ms > start + videoEnd ? 0 : position((ms - start) / tickMs).cursor;
  }
  function runningTick(ms) {
    return ms >= end ? last : Math.max(0, Math.floor(ms / tickMs));
  }
  return { last, end, simEnd, videoEnd, position, fromVideo, runningTick };
}
