// Inspect file types during dragover. Browsers expose the FileList only on drop.
function isMediaFileDrag(transfer) {
  return !!(
    transfer?.files?.length ||
    Array.from(transfer?.types || []).includes('Files') ||
    Array.from(transfer?.items || []).some((item) => item.kind === 'file')
  );
}

export function bindMediaDrop(host, hint, accept) {
  let depth = 0;
  const clear = () => {
    depth = 0;
    hint(false);
  };
  // Capture before native controls (including video) can open a file in this tab.
  for (const type of ['dragenter', 'dragover', 'drop']) {
    host.addEventListener(type, (event) => {
      const transfer = event.dataTransfer;
      if (!isMediaFileDrag(transfer)) return;
      event.preventDefault();
      if (type === 'drop') {
        clear();
        // Snapshot synchronously, before the drag data store is protected again.
        const items = Array.from(transfer.items || []).filter((i) => i.kind === 'file');
        const files = Array.from(transfer.files || []);
        if (!files.length) files.push(...items.map((i) => i.getAsFile?.()).filter(Boolean));
        const folder = items.some((i) => i.webkitGetAsEntry?.()?.isDirectory);
        accept(folder ? [] : files);
        return;
      }
      if (type === 'dragenter') depth++;
      if (type === 'dragover') transfer.dropEffect = 'copy';
      hint(true);
    }, true);
  }
  // Entering a child causes a matching leave on the previous target.
  host.addEventListener('dragleave', () => {
    if (--depth <= 0) clear();
  }, true);
  host.addEventListener('dragend', clear, true);
  host.addEventListener('blur', clear);
  host.addEventListener('pagehide', clear);
}

export function localMediaKind(file) {
  if (!file?.size) throw Error('文件为空，请选择一段录像或一张截图');
  const type = file.type?.toLowerCase();
  if (type?.startsWith('video/')) return 'video';
  if (type?.startsWith('image/')) return 'img';
  if (!type || type === 'application/octet-stream') {
    if (/\.(mp4|mov|webm|m4v|ogv|mkv)$/i.test(file.name)) return 'video';
    if (/\.(png|jpe?g|webp|gif|avif|bmp|heic)$/i.test(file.name)) return 'img';
  }
  throw Error('请选择录像或截图，例如 MP4、MOV、PNG 或 JPG');
}

// Probe a candidate in isolation. The caller swaps it in only after a real frame loads.
export async function prepareLocalMedia(file, clip, waitFor) {
  const kind = localMediaKind(file);
  const video = kind === 'video';
  const node = document.createElement(kind);
  if (video) {
    node.controls = true;
    node.preload = 'auto';
    node.playsInline = true;
    node.muted = true;
  } else node.alt = '导入的实战截图';
  const url = URL.createObjectURL(file);
  try {
    const ready = waitFor(node, video ? 'loadeddata' : 'load');
    node.src = url;
    await ready.catch(() => {
      throw Error('无法解码此文件，请换用可播放的 MP4 或 PNG、JPG 截图');
    });
    if (video ? !node.videoWidth || !Number.isFinite(node.duration) : !node.naturalWidth)
      throw Error('未读到有效画面，请检查文件是否完整');
    if (clip && (!video || Math.abs(node.duration - clip.seconds) > 2))
      throw Error('片段时长与实战索引不一致，请确认文件名与剪辑范围');
    return { node, url, name: file.name };
  } catch (error) {
    URL.revokeObjectURL(url);
    node.removeAttribute('src');
    throw error;
  }
}
