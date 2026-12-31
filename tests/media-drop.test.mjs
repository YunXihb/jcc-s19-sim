import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import test from 'node:test';
import { bindMediaDrop, localMediaKind, prepareLocalMedia } from '../web/media-drop.mjs';

function surface() {
  const host = new EventTarget();
  const drops = [];
  let active = false;
  bindMediaDrop(host, (show) => (active = show), (files) => drops.push(files));
  function send(type, dataTransfer) {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    host.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return { send, drops, active: () => active };
}

test('file drag before the files are exposed is accepted and nested targets do not flicker', () => {
  const { send, active, drops } = surface();
  const before = { types: ['text/uri-list', 'Files'], files: [] };
  assert.equal(send('dragenter', before), true);
  assert.equal(send('dragover', before), true);
  assert.equal(before.dropEffect, 'copy');
  send('dragenter', before);
  send('dragleave', before);
  assert.equal(active(), true);
  const files = [new File(['data'], '片段.mp4'), new File(['data'], '第二段.mp4')];
  assert.equal(send('drop', { files }), true);
  files.length = 0; // the platform clears the drag data store after dispatch
  assert.deepEqual(drops[0].map((f) => f.name), ['片段.mp4', '第二段.mp4']);
  assert.equal(active(), false);
});

test('text, URL, pointer and unrelated drag events keep their native behavior', () => {
  const { send, drops, active } = surface();
  for (const transfer of [null, { types: ['text/plain', 'text/uri-list'], items: [{ kind: 'string' }] }]) {
    for (const event of ['dragenter', 'dragover', 'drop', 'pointermove']) {
      assert.equal(send(event, transfer), false);
    }
  }
  assert.equal(active(), false);
  assert.deepEqual(drops, []);
});

test('file items work without FileList and a directory is never treated as a video', () => {
  const { send, drops, active } = surface();
  const photo = new File(['png'], 'test.png');
  const item = { kind: 'file', getAsFile: () => photo };
  const entry = { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) };
  assert.equal(send('dragover', { items: [item] }), true);
  assert.ok(active());
  send('drop', { items: [item] });
  send('drop', { items: [entry], files: [photo] });
  assert.deepEqual(drops, [[photo], []]);
  assert.equal(active(), false);
});

test('leaving the page, cancelling or losing focus clears the drop prompt', () => {
  const { send, active } = surface();
  for (const end of ['dragleave', 'dragend', 'blur', 'pagehide']) {
    send('dragenter', { types: ['Files'] });
    assert.ok(active());
    send(end);
    assert.equal(active(), false);
  }
});

test('accept local videos and screenshots including missing MIME, reject unrelated and empty files', () => {
  const kind = (name, type) => localMediaKind(new File(['x'], name, { type }));
  assert.equal(kind('capture.MOV', ''), 'video');
  assert.equal(kind('capture.mp4', 'application/octet-stream'), 'video');
  assert.equal(kind('截屏.PNG', ''), 'img');
  assert.equal(kind('camera', 'video/webm'), 'video');
  assert.equal(kind('screen', 'image/jpeg'), 'img');
  assert.throws(() => kind('fake.mp4', 'text/plain'), /录像或截图/);
  assert.throws(() => kind('a.json', 'application/json'), /录像或截图/);
  assert.throws(() => localMediaKind(new File([], 'empty.mp4')), /文件为空/);
});

test('only decoded media are handed to the UI and rejected object URLs are released', async (t) => {
  let target;
  const original = globalThis.document;
  t.after(() => {
    if (original) globalThis.document = original;
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement(kind) {
      target = {
        kind, videoWidth: 1440, naturalWidth: 800, duration: 300,
        removeAttribute(key) { delete this[key]; },
      };
      return target;
    },
  };
  const movie = new File(['bytes'], 'sample.mp4');
  const image = new File(['bytes'], 'screenshot.png');
  const wait = async (node, event) => {
    assert.equal(node.src, undefined);
    assert.equal(event, node.kind === 'video' ? 'loadeddata' : 'load');
  };
  const clip = await prepareLocalMedia(movie, { seconds: 300 }, wait);
  const still = await prepareLocalMedia(image, null, wait);
  t.after(() => [clip, still].forEach(({ url }) => URL.revokeObjectURL(url)));
  assert.equal(clip.node.muted, true);
  assert.equal(clip.node.controls, true);
  assert.equal(still.node.kind, 'img');
  for (const failure of ['decode', 'duration', 'audio']) {
    let candidate;
    await assert.rejects(prepareLocalMedia(movie, { seconds: 300 }, async (node) => {
      await Promise.resolve();
      candidate = node.src;
      if (failure === 'decode') throw Error('invalid file');
      if (failure === 'duration') node.duration = 20;
      if (failure === 'audio') node.videoWidth = 0;
    }), /解码|时长|有效画面/);
    assert.ok(candidate);
    assert.equal(resolveObjectURL(candidate), undefined);
    assert.equal(target.src, undefined);
    assert.ok(resolveObjectURL(clip.url));
  }
});
