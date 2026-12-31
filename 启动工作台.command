#!/bin/zsh
# 双击启动本地工作台，也可在项目目录执行 ./启动工作台.command
set -eu
cd "${0:A:h}"
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
url='http://127.0.0.1:19719'

studio_is_running() {
  /usr/bin/curl --noproxy '*' -fsS --max-time 1 "$url/api/v1/bootstrap" 2>/dev/null |
    /usr/bin/grep -F '"schema":"jcc-studio/1"' >/dev/null
}

show_studio() {
  echo "请在浏览器打开 $url/"
  if [[ "${ALPHAJCC_NO_OPEN:-0}" != 1 ]]; then
    /usr/bin/open "$url/" || true
  fi
}

if studio_is_running; then
  show_studio
  exit 0
fi

if command -v cargo >/dev/null; then
  cargo build --locked --release --target-dir target
elif [[ ! -x ./target/release/jcc-s19-sim ]]; then
  echo '请安装 Rust 和 Cargo 后再启动，详见 README.md。' >&2
  exit 1
fi

# 由前台进程运行服务，关闭终端或按 Ctrl+C 即可停止。
(
  for attempt in {1..75}; do
    if studio_is_running; then
      show_studio
      exit 0
    fi
    sleep 0.1
  done
) &
exec ./target/release/jcc-s19-sim serve 19719
