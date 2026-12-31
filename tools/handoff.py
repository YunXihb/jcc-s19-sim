#!/usr/bin/env python3
"""Package the local source, collaboration ledger and accepted evidence without Git or media."""
import argparse
from pathlib import Path
import sys
import tempfile
import zipfile

from verify import ROOT, digest, fingerprint, source_files
from work import BOARD, LOG, STATE, audit, encode, lock, path_at, read, require

MANIFEST = "SOURCE-MANIFEST.json"


def snapshot(root):
    data = read(root / STATE)
    tasks = audit(root, data)
    files = {p.relative_to(root).as_posix() for p in source_files(root)}
    files.update((STATE, LOG, BOARD))
    for task in tasks.values():
        if task.get("report"):
            files.add(task["report"])
        for step in task["checkpoints"]:
            for ref in step["evidence"]:
                if ref.startswith("docs/evidence/") and ref.endswith((".md", ".json")):
                    files.add(ref)
                require(ref in files, f"检查点证据不在可交接范围内 {ref}")
    blobs = {name: path_at(root, name).read_bytes() for name in sorted(files)}
    manifest = dict(schema="jcc-handoff/1", source_sha256=fingerprint(root),
                    files={name: digest(raw) for name, raw in blobs.items()})
    return manifest, blobs


def pack(root):
    with lock(root):
        manifest, blobs = snapshot(root)
        raw = encode(manifest).encode()
        folder = root / "out/handoff"
        folder.mkdir(parents=True, exist_ok=True)
        dest = folder / f"AlphaJCC-{digest(raw)[:12]}.zip"
        # Write in a private directory, then publish the complete ZIP in one rename.
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            archive = Path(tmp) / dest.name
            with zipfile.ZipFile(archive, "w") as out:
                for name, body in {**blobs, MANIFEST: raw}.items():
                    info = zipfile.ZipInfo("alphajcc/" + name)
                    info.create_system = 3
                    info.external_attr = (0o100755 if name == "启动工作台.command" else 0o100644) << 16
                    out.writestr(info, body, compress_type=zipfile.ZIP_DEFLATED)
            require(snapshot(root)[0] == manifest, "打包期间文件变化，请复核后重试")
            archive.replace(dest)
    return dest


def check(root):
    original = read(root / MANIFEST)
    current, _ = snapshot(root)
    expected, actual = original["files"], current["files"]
    diffs = [n for n in sorted(set(expected) | set(actual)) if expected.get(n) != actual.get(n)]
    require(not diffs, "与交接包不同的文件 " + ", ".join(diffs))
    require(current == original, "交接清单或源码指纹不同")
    return current


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="解包后在副本内核对清单与任务")
    args = parser.parse_args()
    try:
        if args.check:
            manifest = check(ROOT)
            print(f"交接校验通过 · {len(manifest['files'])} 个文件 · {manifest['source_sha256']}")
        else:
            print(pack(ROOT).relative_to(ROOT))
        return 0
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print("交接失败", error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
