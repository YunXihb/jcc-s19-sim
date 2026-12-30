# jcc-s19-sim

金铲铲之战 S19「棱彩音乐盛典」的非官方离线战斗分析工具。输入双方的站位、星级、装备和可选战前条件，得到一场战斗的结果，或按同一组随机种子对比两个方案。Rust 库和命令行共用同一套计算逻辑，无需连接游戏客户端。

**目前适合做机制实验。** 国服实验参数已接入部分面板和技能系数，索敌、行走、施法时间和多数技能仍依赖上游 TFT 数值模型。尚未通过手游实战录像验收。详见[实测结果与已知差异](docs/引擎验收.md)。

## 跑第一局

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
"$SIM" grid 80 > out/grid.json
"$SIM" catalog > out/catalog.json
```

所有命令把 JSON 写到标准输出，报错写到标准错误并以状态码 2 退出。输入文件可用 `-` 代替，从标准输入读取。生成的 `out/` 和编译目录不进入版本控制。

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

## 读战报

| 命令 | 重点字段 |
|---|---|
| `check` | `board` 和 `opponent` 中的实例编号及全局格号。`board_traits` 和 `opponent_traits` 显示羁绊计数，`tier=0` 表示未达门槛。`instruments` 为两边各自的 0–27 局部格号 |
| `run` | `outcome` 取 `board`、`opponent`、`double_ko` 或 `timeout`。`duration_ms` 为毫秒。`scores` 分开统计扣血、护盾、承伤、过量伤害及首次施法。`damage = hp_damage + shield_damage` |
| `replay` | 包括 `run` 的数据，另含 `replay.frames`、`movements`、`stuns`、`attacks`、`casts` 和 `hits`。输入 `review=true` 时 `run` 也会输出这些内容 |
| `sample` | 从起始种子连续运行 N 局，不分配回放帧。`totals` 记录各类结果和累计值，胜率以所有局为分母。`mean_damage_by_actor` 按开局实例排序，召唤物的输出另列 |
| `compare` | 在相同种子上配对计算，`transitions` 的行是改动前，列是改动后，索引见 `outcome_order`。`first_outcome_change_seed` 可用来单独回放第一局发生胜负变化的对局 |

回放的 `tick` 从 0 开始，乘 `opening.tick_ms` 得毫秒。每帧 `actors` 的下标对应 `scores[].actor`，先我方，再对方，最后预留召唤物。未出生的召唤物根据 `summons[].born` 识别。`stuns[].until_tick` 表示命中时算出的控制结束步，后续效果可能改变控制状态。`movements` 的起止格相同时也可能发生了技能。`hits` 按结算顺序记录命中，`launched` 与 `tick` 分别指发起和结算。不同事件表之间没有全局逐笔序号，同一步的最终状态以该帧为准。

## 扩展与复测

| 路径 | 用途 |
|---|---|
| [crates/s19-core](crates/s19-core/UPSTREAM.md) | Apache-2.0 上游数值内核和本地改动，含[局内参数](crates/s19-core/src/profile.rs)、[直线判定](crates/s19-core/src/combat/geometry.rs)、[位移事件](crates/s19-core/src/combat/movement.rs) |
| [src/input.rs](src/input.rs)、[src/board.rs](src/board.rs) | 阵容校验、羁绊预览、坐标变换 |
| [src/report.rs](src/report.rs)、[src/batch.rs](src/batch.rs) | 战报、逐帧记录和同种子对照 |
| [tools/catalog.py](tools/catalog.py) | 按固定的腾讯图鉴快照复算数据映射和基础差异。仅开发时需要 Python |
| [开发方案](开发方案.md)、[英雄核对表](docs/英雄核对表.md)、[验证用例](docs/验证用例.md) | 选型、逐个形态的待核验机制和实战测试计划 |

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
```

可选的 `python3 tools/catalog.py --check` 会联网核对[腾讯图鉴](https://game.gtimg.cn/images/lol/act/jkzlk/js/19/19.19.4-S20/chess.js)。已有同一版原始文件时，使用 `--source-dir 路径 --check` 离线核对，目录需要包含 `chess.js`、`job.js`、`race.js` 和 `equip.js`。省略 `--check` 会重建两份数值文件。更换版本需重新核实形态编号和技能分支。

上游出处及许可见 [UPSTREAM.md](crates/s19-core/UPSTREAM.md) 和 [Apache-2.0](crates/s19-core/LICENSE)。本仓库未引入原版角色美术、音频或客户端文件。
