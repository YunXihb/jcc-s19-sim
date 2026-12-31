# 多 Agent 协作与交接

[目标](项目目标.md) · [看板](任务看板.md) · [测试](测试计划.md) · [决策](decisions/README.md) · [日志](../harness-progress.txt)

## 从哪里开始

用 `python3 tools/work.py status` 查可领任务，`show IN-01` 查接手信息。看板和任务文件可离线阅读，不需要安装专用插件。任务编号与步骤号一起引用，例如 `IN-02/2`。复查时从步骤往回找目标、关联决策、修改范围和复测命令，往后找对应的测试报告。

| 同一批可分工的例子 | 负责人关注点 | 交付给谁 |
|---|---|---|
| IN-01 · 输入契约 | 旧 JSON、未知值、实例归属与内核字段 | IN-02、IN-03、IN-04 |
| QA-01 · 独立验证 | 结算前后分账、反例定位 | QA-02 机制复核 |
| CAL-01 · 测量 | 来源去重、冻结与留出隔离 | CAL-02 样本标注 |
| UI-01 · 前端 | 中文标签、同名区分与无图环境 | UI-02、UI-03 |

推荐先完成前三项 P0。并发数按实际可用成员安排。可认领只表示当前没有占用，实际领取时会再次检查前置任务和文件范围。例如 UI-01 与 REPLAY-01 都涉及 `src/studio/mod.rs`，其中一项先认领后另一项需要等待。IN-02、IN-03、IN-04 同理。

## 共享状态与工作副本

直接从主仓库克隆。已克隆的开发者先核对分支、工作区改动和集成者给出的提交号。同机并行时，下面演示如何从主目录为 IN-01 新建独立工作区。

```sh
git clone https://github.com/cacdcaecawae/jcc-s19-sim.git
cd jcc-s19-sim
git rev-parse HEAD
python3 tools/work.py check
python3 tools/verify.py quick
export HARNESS_STATE_ROOT="$PWD"
git worktree add -b task/in-01 ../jcc-in-01 HEAD
cd ../jcc-in-01
```

提交时核对 `git diff --cached --stat` 和 `git diff --cached --check`。说明中写任务号、实测结论和已知限制。推送后，用 `git rev-parse HEAD` 对照 `git ls-remote origin refs/heads/main`，交接时给出对应提交链接。若使用任务分支，改为核对该分支。不要覆盖远端新增的提交。

- 集成者持有主工作目录，也是唯一的任务台账目录。新建 worktree 使用已提交的文件。需要离线传递未提交的版本时，可选用 `python3 tools/handoff.py` 并在解压的副本中用 `python3 tools/handoff.py --check` 核对清单。常规 Git 协作无需生成压缩包。
- 同机不同副本通过环境变量指向主目录。任务命令更新公共 `harness-tasks.json`、`harness-progress.txt` 与生成看板。测试在各自副本运行，报告写入各自的 `out/verify/`。不要合并副本里的旧任务文件、旧看板或旧日志。
- 异机无法共用状态目录时，集成者负责所有认领、记录和验收。工作者只回传任务范围内的文件、差异、命令和结果。没有共享台账的两个独立副本无法发现对方的锁。
- 用独立的成员名。下面以尚未完成的 IN-01 为示例，在工作副本根目录执行。替换实际路径和检查点说明，示例本身不会被工具自动执行。

```sh
export HARNESS_WORKER_ID=contract-a
# 如果新开终端，重新设置 HARNESS_STATE_ROOT 指向上述主目录
: "${HARNESS_STATE_ROOT:?请先设置共享台账目录}"
python3 tools/work.py status
python3 tools/work.py show IN-01
python3 tools/work.py claim IN-01
python3 tools/verify.py quick
```

先复现问题或保存原始对照，修改后记录真实结果。每一步只登记一次，证据是仓库相对路径。大的日志和视频不作为唯一凭证，提取可分享的小样例、断言或说明。可用 `--agent contract-a` 代替成员环境变量。

```sh
python3 tools/work.py step IN-01 1 --note "完成字段表，列出两侧零值和未填行为" --evidence docs/decisions/ADR-004.md tests/fixtures/opening-conditions.json
python3 tools/work.py note IN-01 --note "记录失败命令、退出码、首个差异、证据目录与复测方法"
python3 tools/work.py renew IN-01
python3 tools/work.py release IN-01 --note "已完成第 1 步。下一步核对兼容样例，改动见交接文件"
```

## 规则与中断恢复

1. 前置任务全完成且路径无重叠才能领取。声明目录覆盖其所有子路径。范围用于协调，文件系统不会被工具强行隔离。领取后留存成员、时间、基线、会话和 4 小时租约。每次 `step` 或 `renew` 延长租约。
2. 需要交接就记录 `release`。缺外部条件时用 `release 编号 --blocked --note "缺什么、已做什么、怎样继续"`。解除阻塞或租约过期时，先找原成员确认工作已停止并核对最近的检查点和改动，再用 `claim 编号 --note "接手依据"`。过期任务仍占住它的路径，避免他人抢写。
3. 失败和恢复用 `note` 留痕，任务进度不变。用任务编号查日志，例如 `grep -F '[IN-01]' harness-progress.txt`。重新验证后继续剩余步骤，已验收任务的补充修订分配新编号。
4. 写操作短暂占用 `/tmp/harness-目录摘要.lock`。遇到锁先重试，核对提示中的 PID 及其进程，再由集成者处理确认失效的锁。若中断导致状态与看板不符，先备份当前文件，再对照 `harness-tasks.json.bak`、追加日志和证据。可用 `python3 tools/work.py board` 重建派生看板，`check` 再验一次。保留原日志，缺证据时先重跑，恢复操作另记缘由。
5. 新任务复制[任务模板](任务模板.json)到本地临时文件，换唯一编号并填写真实验收条件，再运行 `python3 tools/work.py add 路径 --agent integrator`。目标、决策、检查编号与前置任务必须存在。修改进行中任务的范围时，先释放并协调，涉及已完成工作时保留原记录，创建后继任务。

## 集成和验收

工作者在自己的副本跑测试并交接。集成者对照任务路径，仅合并属于该项的改动。在公共目录由原持有人完成验收，或先交接再由集成者认领。验收命令要求所有检查点、当前会话开始后生成的报告和相应日志。已有缺口可由其他任务负责，同一任务名下尚未通过的 GAPS 会阻止关单。

```sh
python3 tools/work.py check
python3 tools/verify.py full
# 用上一步打印的真实路径。需要额外测量的任务参照测试计划。
python3 tools/work.py finish IN-01 --report out/verify/本次目录/report.json --note "写实际完成情况、限制和后续编号"
python3 tools/work.py status
```

验收后保留精简报告 `docs/evidence/编号.json`。原始逐项日志保留在验证目录，无需共享个人路径或原片。运行任务命令不改变 Git 分支、暂存区或远端。每次合并新的代码，都要在合并后的树上重新验证，过去的报告只说明当时的状态。

## 交接格式

```text
任务/步骤    编号、负责人、下一位接手人
版本与输入    代码基线、源码指纹、规则、样例、种子区间
改动与边界    改动文件、跨模块约定、对应 ADR
验证          命令、通过/失败/未执行、证据相对路径
已知风险      首个偏差、未验证的假设、必要的外部条件
下一步        从哪一步继续、最小复现命令、解除阻塞条件
```
