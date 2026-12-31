# jcc-s19-sim

金铲铲之战 S19「棱彩音乐盛典」的非官方离线战斗分析工具。输入双方的站位、星级、装备和可选战前条件，得到一场战斗的结果，或按同一组随机种子对比两个方案。浏览器工作台、命令行和 Rust 库共用同一套计算逻辑，无需连接游戏客户端。

**目前适合做机制实验和复盘。** 已用 5 场公开录播的 11 个片段检查识别，记录 27 个独立对战回合，其中 4 个普通开局和 1 个中途穿装案例可直接复测。现有数据不足以估计手游预测准确率。索敌、行走、施法时序和部分技能仍依赖上游 TFT 数值模型。详见[数值复核与录播实测](docs/校准与实测.md)和[引擎验收](docs/引擎验收.md)。

## 只把录像转成网格动图

工作台启动后，打开[录像转动图](http://127.0.0.1:19719/grid)，或在「实战对照」选择「录像转网格动图」。拖入横屏录像，选择回合，点「下载 GIF 动图」。可以直接查看棋子的走位、血量和法力，无需填写阵容。也可以先试[内置 2-1 数值回合](http://127.0.0.1:19719/grid#demo)。

页面已复用原仓库 [viewer/portraits](web/portraits/NOTICE.md) 内置全部 94 个棋子头像（编译时按国服英雄 ID 嵌入，2-1 示例开箱即显示）；点右上角「图标库」可导入本机目录、ZIP 或图片覆盖头像，或补齐装备、羁绊与强化图标。点棋子名校对身份，点头像单独换图，未识别棋子缺图时尝试从本次录像截取。

也可以用 Node.js 在本地生成独立页面，双击生成的 `out/grid/index.html` 即可使用（加 `--no-art` 可生成不含内置头像的纯文本版）。它可以离线运行，转换期间不会请求推演接口。

```sh
node tools/build_grid_converter.mjs
node tools/build_grid_converter.mjs out/grid/index.html --no-art
```

[操作和读数说明](docs/录像对照.md)列出了短片、遮挡、蓝量缺失和头像导出的处理方式。

## 开发与协作

[项目目标](docs/项目目标.md) · [任务看板](docs/任务看板.md) · [测试计划](docs/测试计划.md) · [决策记录](docs/decisions/README.md) · [多 Agent 协作](docs/多Agent协作.md)

第一次接手先看 [AGENTS.md](AGENTS.md) 和[移植范围](docs/移植范围.md)。已有工作区可以跳过前两行。

```sh
git clone https://github.com/cacdcaecawae/jcc-s19-sim.git
cd jcc-s19-sim
python3 tools/work.py status
python3 tools/work.py check
python3 tools/verify.py quick
python3 tools/verify.py full
```

完整验证会构建当前版本，用临时端口比对工作台和命令行。报告写入 `out/verify/`。出现 `with_gaps` 表示已登记的输入缺口仍可复现。查看具体受影响的任务请读报告里的 GAPS。

团队通过 Git 提交号对齐版本。多位开发者同时处理任务时，按[协作流程](docs/多Agent协作.md)使用独立分支和共享台账。

## 打开工作台

macOS 可双击 [启动工作台.command](启动工作台.command)。也可以在仓库根目录执行下方命令，然后打开 [本地工作台](http://127.0.0.1:19719/)。

```sh
cargo run --locked --release -- serve
```

首次打开会载入一场 8 对 8。以下三条路径都可直接试用。

- **布阵与回放**　点「开始推演」看逐帧站位、首次施法和终局战报。选棋子可设置中途穿装时间。
- **站位优化**　锁定不动的棋子，搜索移动和交换方案。用独立种子复测，查看同种子的调整前后回放。也可点「设为基准」后手动换装，再进入「方案对比」。
- **实战对照**　打开「实战样本 → 穿装复盘」查看预测失败的一局，点「对照减伤假设」检查机制差异。关联本机片段后点「并排回放」，可让录像与棋盘按同一时钟播放，跳到血量偏差最大的时点。也可扫描自己的录像，核对开局、血条和结算。底部「数值校准」可搜索当前参数。

服务启动后可直达[实战样本](http://127.0.0.1:19719/#samples)、[失败案例](http://127.0.0.1:19719/#case-h)和[校准表](http://127.0.0.1:19719/#calibration)。操作步骤和请求格式见[工作台与本地 API](docs/工作台.md)。

## 从命令行跑第一局

在仓库根目录使用 Rust 和 Cargo。开发环境为 Rust 1.96.1。首次构建会按锁文件下载依赖，之后可以离线运行。

```sh
cargo build --locked --release
SIM=./target/release/jcc-s19-sim
"$SIM" run examples/duel.json
```

样例为二星亚索和二星布隆，双方各自放在 A4。默认种子 0 时，战斗持续 18.75 秒。亚索对生命造成 1,980 点伤害，另有 523 点被护盾吸收。首轮突刺发生在第 12 步，落点从 31 变到 23。

```sh
mkdir -p out
"$SIM" replay examples/duel.json > out/duel.json
"$SIM" check examples/8v8.json
"$SIM" sample examples/8v8.json 1000 > out/1000.json
"$SIM" compare examples/8v8-jhin.json examples/8v8.json 48 > out/compare.json
"$SIM" optimize examples/8v8-jhin.json balanced > out/positions.json
"$SIM" evaluate examples/observed-timed.json > out/observed-timed.json
"$SIM" evaluate-set examples/observed-set.json > out/observed-set.json
"$SIM" evaluate examples/validation.json > out/evaluation.json
"$SIM" evaluate-set examples/validation-set.json > out/verification.json
"$SIM" grid 80 > out/grid.json
"$SIM" catalog > out/catalog.json
```

数据命令把 JSON 写到标准输出，报错写到标准错误并以状态码 2 退出。输入文件可用 `-` 代替，从标准输入读取。生成的 `out/` 和编译目录不进入版本控制。`validation.json` 和 `validation-set.json` 的实测列用模拟数据构造，只供接口回归。

## 写一份阵容

```json
{
  "profile": "jcc-19.4",
  "round": "4-1",
  "seed": 0,
  "star": 2,
  "board": [
    {"hero": "盖伦", "at": "A3"},
    {"hero": "阿狸", "at": "D6", "items": ["珠光护手"]}
  ],
  "opponent": [
    {"hero": 3552, "at": "A5"},
    {"hero": "烬", "at": "D7", "items": [2001]}
  ]
}
```

- 每方 4 行 7 列。A 是靠近敌人的前排，D 是后排。两方各自在自己的视角顺序填写，**对方无需手动旋转**。战斗中使用全盘 0–55 的格号，`grid` 会列出全部坐标和邻接关系。
- `hero` 接受中文名称或四位形态编号。两种阿卡丽分别填 `5550` 和 `5551`。编号可以是数字或字符串。`items` 最多三件，支持中文名或图鉴编号。映射清单见 [catalog.json](data/catalog.json)。
- 全局 `star` 默认 2，单枚棋子可用 `star` 覆盖。当前支持一至三星。回合接受第 2–8 阶段的第 1、2、3、5、6 个小回合。重格、越界、重名歧义、未知字段及没有适配的装备会报错。
- `profile` 默认 `jcc-19.4`。也支持旧输入中的 `"version": "19.4"`。`tft-19.1c` 用于上游对照。`--profile` 和 `--seed` 可覆盖文件中的参数。`--swap` 连同装备、强化和战前条件交换双方位置，战报中的 `board` 始终指交换后的我方。
- `board_options` 和 `opponent_options` 可分别指定 `level`、`instruments`、`auto_instruments`、`idol`、`copies`、`spotlight`、`true_side`（A 或 B）、`first_bias`、`second_bias` 和 `big_solo`。需要位置的选项用本方坐标，需要人物的选项用名称或形态编号。未提供时沿用内核默认值。已知选项间的冲突会被拒绝。
- `augments` 和 `opponent_augments` 接受至多三个不同的[内核强化标签](crates/s19-core/src/study/augments.rs)，使用 snake_case，例如 `ascension`。兼容 `opponentAugments`。暂未接入完整的局外叠层和强化历史。
- `through_width_permille` 是用于校准部分直线技能的实验参数。默认 1000，可选 250–3000。`--through-width` 可在单次运行时覆盖它。格数、行走距离和普通攻击射程保持独立。
- 棋子可选填 `"timed_items":[{"at_ms":1500,"item":"反曲之弓"}]`。事件按时间升序填写，合成时通过 `replaces` 指定已装备的散件。支持范围与凯南减伤实验见[工作台](docs/工作台.md#中途穿装与机制实验)。

## 读战报

| 命令 | 重点字段 |
|---|---|
| `check` | `board` 和 `opponent` 中的实例编号及全局格号。`board_traits` 和 `opponent_traits` 显示羁绊计数，`tier=0` 表示未达门槛。`instruments` 为两边各自的 0–27 局部格号 |
| `run` | `outcome` 取 `board`、`opponent`、`double_ko` 或 `timeout`。`duration_ms` 为毫秒。`scores` 分开统计扣血、护盾、承伤、过量伤害及首次施法。`damage = hp_damage + shield_damage` |
| `replay` | 包括 `run` 的数据，另含 `replay.frames`、`equipment`、`movements`、`stuns`、`attacks`、`casts` 和 `hits`。输入 `review=true` 时 `run` 也会输出这些内容 |
| `sample` | 从起始种子连续运行 N 局，不分配回放帧。`totals` 记录各类结果和累计值，胜率以所有局为分母。`mean_damage_by_actor` 按开局实例排序，召唤物的输出另列 |
| `compare` | 在相同种子上配对计算，`transitions` 的行是改动前，列是改动后，索引见 `outcome_order`。`first_outcome_change_seed` 可用来单独回放第一局发生胜负变化的对局 |
| `optimize` | 可选 `quick`、`balanced`、`deep` 或设置文件。返回候选变化、两组结果、配对检验与示例种子。`recommended=null` 表示没有足够证据推荐 |
| `evaluate` | 对照已知结果。`prediction` 是独立推演，`brier` 统计胜负概率误差，`duration_error_ms`、`units` 和可选的 `health` 给出可观测项目的误差 |
| `evaluate-set` | 对一组已保存的记录重新推演，`mean_brier` 按实战场次等权平均，逐项返回平均绝对误差和有效样本数 |

回放的 `tick` 从 0 开始，乘 `opening.tick_ms` 得毫秒。每帧 `actors` 的下标对应 `scores[].actor`，先我方，再对方，最后预留召唤物。未出生的召唤物根据 `summons[].born` 识别。`stuns[].until_tick` 表示命中时算出的控制结束步，后续效果可能改变控制状态。`movements` 的起止格相同时也可能发生了技能。`hits` 按结算顺序记录命中，`launched` 与 `tick` 分别指发起和结算。不同事件表之间没有全局逐笔序号，同一步的最终状态以该帧为准。

## 扩展与复测

| 路径 | 用途 |
|---|---|
| [crates/s19-core](crates/s19-core/UPSTREAM.md) | Apache-2.0 上游数值内核和本地改动，含[局内参数](crates/s19-core/src/profile.rs)、[直线判定](crates/s19-core/src/combat/geometry.rs)、[位移事件](crates/s19-core/src/combat/movement.rs) |
| [src/input.rs](src/input.rs)、[src/board.rs](src/board.rs) | 阵容校验、羁绊预览、坐标变换 |
| [src/report.rs](src/report.rs)、[src/batch.rs](src/batch.rs) | 战报、逐帧记录和同种子对照 |
| [站位搜索](src/optimization.rs)、[中途穿装](src/timed.rs)、[血量观测](src/evaluation/health.rs) | 候选排序与复测、时间线校验、逐时点血量对照 |
| [识别器](web/vision.mjs)、[连续血条](web/trace.mjs)、[本机解码](tools/analyze_recording.mjs)、[录播检查](tools/check_recordings.mjs) | 浏览器与 Node 共用图像测量逻辑，原片无需上传 |
| [同步时间轴](web/timeline.mjs)、[并排回放](web/linked.js) | 原片按开战时间与首个种子的模拟帧对齐，较早结束的一侧停在最后一帧 |
| [src/evaluation.rs](src/evaluation.rs)、[src/studio](src/studio)、[web](web) | 实测评估、仅监听本机的 JSON 接口、编辑和回放界面 |
| [tools/catalog.py](tools/catalog.py) | 按固定的腾讯图鉴快照复算数据映射和基础差异。仅开发时需要 Python |
| [开发方案](开发方案.md)、[英雄核对表](docs/英雄核对表.md)、[验证用例](docs/验证用例.md) | 选型、逐个形态的待核验机制和实战测试计划 |

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo build --locked --release
mkdir -p out
python3 tools/check_studio.py
node --test tests/*.test.mjs
node tools/check_recordings.mjs
python3 tools/compare_calibration.py > out/calibration-check.json
```

可选的 `python3 tools/catalog.py --check` 会联网核对[腾讯图鉴](https://game.gtimg.cn/images/lol/act/jkzlk/js/19/19.19.4-S20/chess.js)。已有同一版原始文件时，使用 `--source-dir 路径 --check` 离线核对，目录需要包含 `chess.js`、`job.js`、`race.js` 和 `equip.js`。省略 `--check` 会重建两份数值文件。更换版本需重新核实形态编号和技能分支。新补丁先用 [版本差异核对工具](docs/19.2e版本核对.md)，不会自动覆盖历史规则。

上游出处及许可见 [UPSTREAM.md](crates/s19-core/UPSTREAM.md) 和 [Apache-2.0](crates/s19-core/LICENSE)。内置的 94 张棋子头像及其来源见[头像说明](web/portraits/NOTICE.md)。仓库不包含游戏音频或客户端文件。
