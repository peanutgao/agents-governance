# ADR 0002 · 分阶段引入 npx / Node CLI 入口

适用于 3.16.0 起。当前行为详见[CLI 入口契约](../specs/cli/entry.md)。

- **决定。** 新增 `bin/gov.js` 与 `package.json`，提供 `npx gov` 入口。`bin/gov.js` 用 Node 内置模块完成命令解析、参数校验和分发，内部仍调用既有 shell / Python 脚本。原 `bash scripts/gov` 保留，作为不依赖 Node 的入口。
- **理由。** macOS 自带 bash 3.2 在 `set -u` 下展开空数组会报 `unbound variable`；Node 路由层消除入口层面的同类风险，同时满足通过 npx 执行的需求。保留 bash 入口是因为仓库既有部署不要求 Node，直接替换会破坏兼容承诺。
- **阶段。** 本次只完成入口层。内部实现（约 8,400 行 `scripts/`、2,000 行项目 kit、6,900 行测试）的 Node 迁移、测试迁移与 npm 发布留待后续独立阶段，每阶段单独评审和验证。
- **稳定命令。** `install` 事务末尾与 bootstrap 共用 `install-gov-launcher.sh`，把 `gov` 安装到 `~/.local/bin` 并在需要时补 PATH；顶层 `--update` 等长选项别名映射到同名子命令，便于从任意目录直接更新。
- **开发模式。** 3.17.0 增加 `install --dev`：分发工作树而非 `git archive HEAD`，跳过提交/版本/远端门禁，并写到隔离沙箱（默认在真实 HOME 下的 `dev-sandbox`，可用 `AGENTS_GOVERNANCE_TEST_HOME` 覆盖）。之所以不能只关掉干净树检查，是因为正常分发源头是提交树，跳过检查会静默安装旧内容。
- **代价。** 短时间内存在两个入口，须由同一份 CLI 契约约束；`bin/` 与 `package.json` 尚未纳入 `check-version-bump.sh` 的 `RULE_PATHS`，改动这两处时需手动递增 `VERSION`。
