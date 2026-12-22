# CLI 入口契约

状态：`active`。适用于 3.16.0 起；开发模式自 3.17.0 起。

## 两个入口

- `bash scripts/gov <command> [args...]`： bash 入口，不要求 Node。
- `npx gov <command> [args...]`：从仓库根目录执行的 npx 入口，要求 Node >= 18；`package.json` 的 `bin.gov` 指向 `bin/gov.js`。

两个入口共享同一套子命令、参数校验、帮助文本语义与退出码，并调用同一组 `scripts/internal/` 实现。

## 路由与参数

- 子命令：`install`、`update`、`status`、`version`、`doctor`、`repair`、`rollback`、`claude`、`distribute`、`skills`、`check`、`project`、`approval`、`verify`、`test`、`help`。
- 无命令、未知命令、缺参、非法取值、多余参数退出 2；帮助退出 0；内部脚本失败时透传其退出码。
- `install` 的 `--mode <personal|team|core>` 与 `--overwrite-all` 原样传给 `deploy.py`；无参时不得向 `deploy.py` 传任何位置参数。

## 稳定命令入口

- `install` 事务末尾调用 `scripts/internal/install-gov-launcher.sh`，把 `gov-launcher.sh` 安装为 `~/.local/bin/gov`；bootstrap 复用同一实现。
- 已存在的同名 `gov` 且不是本方案写入的入口时不覆盖，只提示。
- 启动器定位仓库的顺序：`AGENTS_GOVERNANCE_REPO` > `installation.json` 登记的仓库 > 历史 bootstrap 目录。
- 若目标 shell 配置未包含 `.local/bin`，追加 `export PATH="$HOME/.local/bin:$PATH"` 并备份原文件；已包含则不改动。
- 命令入口安装失败只告警，不回滚已完成的规则分发与 Skills 同步。
- 顶层长选项 `--install`、`--update`、`--status`、`--version`、`--doctor`、`--repair`、`--rollback` 分别等价于同名子命令；`gov --update` 可用于更新。

## 卸载

- `gov uninstall [--dry-run] [--keep-state] [--yes]` 清理规则入口、真源、快照、受管 Skills、launcher、shell profile 中的 PATH 注入与状态目录。
- 默认完整清理；`--dry-run` 只预览；`--keep-state` 保留状态目录；非交互环境需 `--yes`，交互终端会二次确认。

## Agent 检测与选择

- `gov agents [--json]` 列出受支持的 agent，并按本机目录/命令检测是否已安装。
- `gov install --agents <列表|all|detected>` 限定安装目标；选择保存到 `~/.local/state/agents-governance/agents.json`。
- 未传 `--agents` 时：交互终端每次安装都会提示选择（默认预填上次选择或已检测到的 agent）；非交互环境沿用已保存选择，没有则全部。

## 发布包链路

- `gov build` 产出 `dist/gov-release/`：VERSION、global/、manifest.json（逐文件 sha256）。门禁在构建时执行；`--dev` 跳过门禁并标记来源为 working-tree。
- `gov install --from <dir>` 校验 manifest 后从发布包安装：`installation.json` schema 2 为状态真相源；安装前快照受管路径，失败自动回滚；`gov rollback` 在新 schema 下走 Node。
- `gov install --dev` 等价于 `build --dev` + 从发布包安装（隔离沙箱）。
- 其余子命令当前仍委托既有实现，保证功能完整；后续阶段逐步迁入 Node。

## 开发模式

- `gov install --dev [--skip-skills]` 用于开发期验证未提交改动。隔离目录优先取 `AGENTS_GOVERNANCE_TEST_HOME`，其次是记住的上次路径，最后回退到真实 HOME 下的 `dev-sandbox` 默认沙箱；无需任何环境变量即可运行。
- 开发模式从工作树分发规则，跳过干净树、VERSION 递增、本地测试套件与远端新鲜度门禁；所有写入限制在隔离 HOME，不触碰真实全局配置。
- 输出以 `⚠️ 开发模式` 标记；`--skip-skills` 跳过 Skills 同步与退役清理，供离线开发使用。
- 正式分发仍走原门禁，不允许通过开发模式下发到真实 HOME。

## 不变量

- Node 入口只做解析、校验和分发，不重新实现 `deploy.py`、`skills.py`、`distribute.sh` 等内部逻辑。
- 交互提示只在 stdin 与 stdout 均为 TTY 时出现。
- 版本提示沿用 24 小时节流缓存，可用 `AGENTS_GOVERNANCE_NO_UPDATE_CHECK=1` 关闭。

## 范围外

- `scripts/internal/` 与 `templates/project/kit/scripts/governance/` 下的实现仍为 shell / Python，尚未迁移到 Node。
- 本次未发布 npm 包；`npx gov` 仅在仓库根目录可用。
