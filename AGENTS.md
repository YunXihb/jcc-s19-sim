# AlphaJCC 协作入口

这是金铲铲 S19 双方单场推演工具。先读[项目目标](docs/项目目标.md)和[任务看板](docs/任务看板.md)，再按任务查[决策](docs/decisions/README.md)、[测试](docs/测试计划.md)与[交接流程](docs/多Agent协作.md)。用户的最新指示优先。[GitHub 主仓库](https://github.com/cacdcaecawae/jcc-s19-sim)的 `main` 是共享基线。遵循用户对当前任务的提交和推送指示。

## 接手

1. 先用 `git status --short --branch` 和 `git rev-parse HEAD` 核对工作区与基线。运行 `python3 tools/work.py check` 验证任务记录，`python3 tools/work.py status` 查看可认领任务。保留已有的未提交内容。
2. 指定 `HARNESS_WORKER_ID`，在独立副本设置 `HARNESS_STATE_ROOT` 指向同一集成目录。异机无法共享目录时由集成者代记。先看 `python3 tools/work.py show 编号`，领取后只写声明范围。需要跨范围时在交接中写明接口和依赖。
3. 先复现再修改。每一步记录任务编号、实际结果和可移交证据。执行 `python3 tools/verify.py quick` 做日常检查，合并后由集成者跑 `python3 tools/verify.py full` 与任务指定的可选项。原始输出位于 `out/verify/`。完成记录要能对应同版本日志。
4. 交接时列出已做步骤、改动文件、验证结果、已知偏差和下一步。不要覆盖他人工作。不要用硬重置、清空目录或自动提交来恢复任务状态。

## 代码边界

- `crates/s19-core` 保留固定上游和双规则集。修改导入文件时标明本地修改，保留许可与来源。基线摘要变化要记录首个差异，避免用更新预期掩盖变化。
- `src/input.rs` 负责约束与映射，`src/report.rs` 负责逐笔和终局，`src/batch.rs` 与 `src/optimization.rs` 负责采样和站位。两侧均从自己的 A 排填写。不要按名字绑定同名棋子。换边、重放、秘法手套分支和验证种子都要覆盖。
- `web/` 由 `src/studio/mod.rs` 编进程序。验证页面前重建，联调脚本用临时端口，避免重启使用者的本地服务。对界面改动另测桌面与窄屏。
- `tools/catalog.py` 生成 `data/catalog.json` 和 `crates/s19-core/src/jcc-19.4.json`。追溯到快照和规则后调整生成逻辑。原片、个人标注、本机输出留在 `out/`。测试使用可共享的最小夹具。
- 样本计数按原始对局分组。保持预测与实测标签隔离。事后穿装、调参材料、识别留出和预测盲测分别报告。一条模拟回归通过不能证明国服机制准确。
