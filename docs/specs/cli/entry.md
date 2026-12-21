# CLI 入口契约

状态：`active`。适用于 3.16.0 起。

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

## 不变量

- Node 入口只做解析、校验和分发，不重新实现 `deploy.py`、`skills.py`、`distribute.sh` 等内部逻辑。
- 交互提示只在 stdin 与 stdout 均为 TTY 时出现。
- 版本提示沿用 24 小时节流缓存，可用 `AGENTS_GOVERNANCE_NO_UPDATE_CHECK=1` 关闭。

## 范围外

- `scripts/internal/` 与 `templates/project/kit/scripts/governance/` 下的实现仍为 shell / Python，尚未迁移到 Node。
- 本次未发布 npm 包；`npx gov` 仅在仓库根目录可用。
