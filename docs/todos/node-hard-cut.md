# 计划：gov 一次性硬切到 Node + 构建/分发解耦

状态：`draft`。目标版本 4.0.0。用户已确认范围含运行时、分发源、门禁三层，迁移策略为一次性硬切（不保留兼容层）。

## 目标

1. 单一运行时：Node >= 20，仅使用内置模块，不引入第三方依赖。
2. 分发源从 `git archive HEAD` 解耦为显式构建产物，install 只消费发布包。
3. 门禁从 install 移到 build：版本递增、路径检查、本地测试、远端新鲜度在构建时执行；`--dev` 构建跳过门禁。
4. 删除 bash / Python 入口与兼容层，最终只保留一个 `gov` 命令。

## 目标架构

- `bin/gov.js`：唯一 CLI 入口，负责路由、参数校验、退出码。
- `gov build [--dev]`：产出 `dist/gov-release/`，含 `VERSION`、`global/`、`scripts/`、`manifest.json`。门禁在 build 执行；`--dev` 从工作树构建并跳过门禁。
  - **不打包 skills**：上游 Skills 按锁定 commit 从 codeload 下载，与 HEAD 无关，保持独立下载链路。
- `gov install [--from <dir>]`：从发布包安装；默认取本地 `dist/gov-release/`。不再读取当前工作树或 git HEAD。
- `gov update`：解析目标版本 → 获取发布包 → 安装。
- `gov status` / `check` / `project` / `approval`：全部 Node 实现。
- `gov verify`：状态存储从 sqlite3 改为 JSON + 文件锁，规避 Node 内置 sqlite 仅在 22+ 实验可用的问题；保留现有任务语义与并发不变量。
- 状态：`~/.local/state/agents-governance/installation.json`，新 schema，不读旧状态。
- launcher：`~/.local/bin/gov` 改写为定位 `bin/gov.js`，不再依赖 `scripts/gov` 是否存在。

## 分阶段实施（最终一次性切换）

1. **launcher 先行**：改为按 `bin/gov.js` 定位仓库，同时兼容旧布局，直到硬切后再删除兼容分支。
2. Node 骨架：路由 + `build` / `install` / `status` 最小闭环，发布包格式定稿。
3. 迁移规则分发：复制、软链、WorkBuddy frontmatter 生成、快照与回滚；在新模型下明确定义 install 失败时的逆序补偿与 `installation.json` 状态流转。
4. 迁移 Skills：manifest、分层、冲突保护、上游下载、回滚。
5. 迁移 `check` / `project` / `approval` / `verify`（含 JSON 状态迁移）。
6. 迁移测试套件到 `node:test`，保留现有断言语义；覆盖 Windows 路径与软链差异。
7. **硬切顺序**：构建发布包 → 全量验收 → 安装并切换 launcher 指向 → 重建新 schema 状态 → 删除 `scripts/gov`、`scripts/internal/*.sh`、`scripts/internal/*.py`、kit 下 Python 脚本 → 更新 bootstrap / CI / 文档。
8. `VERSION` → 4.0.0，提交。

## 非目标

- 不发布 npm 包（当前 registry 不可达）；`npx gov` 仍从仓库根目录使用。
- 不改变全局规则内容本身。
- 不保留旧入口、旧 `installation.json` 兼容层（仅 launcher 在迁移期临时兼容旧布局）。

## 验收与不变量

- 完成条件：`gov` 全部子命令在 Node 下通过；`bash scripts/gov` 等旧文件不存在；`install` 不需要 git 工作树干净；`--dev` 不需要环境变量；从发布包安装后规则与 Skills 校验通过。
- 不变量：规则分发仍是事务性的（失败可回滚）；上游 Skills 仍按锁定 commit 下载；`installation.json` 仍是整机状态真相源；从任意目录 `gov status` 可用。
- 失败行为：构建门禁失败不得产出发布包；install 消费损坏发布包必须失败关闭；回滚不得破坏已安装副本。
- 验证：全量 `node:test` 通过；本机与隔离沙箱各跑一次 build → install → status → rollback；远端旧仓不再被 launcher 选中。

## 风险

- 本机已装 3.16.0，远端存在旧 bootstrap 仓；硬切必须按第 7 步顺序执行，否则更新链路断裂。
- `verify` 从 sqlite 迁 JSON 需保留并发互斥与崩溃恢复语义。
- 当前执行环境注入 `cp` / `rmdir` shim，会干扰依赖 PATH 拦截的测试；验证需过滤 shim 目录。
