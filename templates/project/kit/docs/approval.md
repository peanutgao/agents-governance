# 审批与发布

项目根目录运行以下命令。处理不可信分支时，用另一个可信治理仓的 `bash scripts/gov approval --repo "$project"` 替代项目脚本入口。

```bash
python3 -I scripts/governance/approval.py validate
python3 -I scripts/governance/approval.py plan
```

validate 检查当前模式和策略是否一致。plan 读取已核验并更新的 origin/HEAD，比较工作树、暂存区和未跟踪文件。检查前确认远端默认分支及当前基线。未知配置、缺失基线、审批失效均不得继续执行敏感动作。文件路径只能估计风险下限，实际风险更高时按较高等级走。没有变化为 R0，普通可逆变更为 R1。历史迁移的修改、删除和改名都会被拦截。恢复前执行下列只读检查，发布 SHA-256 应来自独立核验的发布包。

```bash
python3 -I scripts/governance/approval.py check-restore "$release" "$file" "$sha256"
```

## 个人

对于 R2 任务，可信宿主能关联用户本人授权事件和实际操作时，记录当次明确授权、范围与结果即可。没有可信来源时由负责人在自己的终端输入确认。下面分别是敏感开发、常规发布和 R3 专项确认入口，按需选择。

```bash
python3 -I scripts/governance/approval.py confirm edit server
python3 -I scripts/governance/approval.py confirm deploy production --artifact "$sha256"
python3 -I scripts/governance/approval.py confirm data-change orders
python3 -I scripts/governance/approval.py confirm policy governance
```

仅使用非敏感别名，事先展示真实影响、预期差异、回滚和不可逆后果。终端是人工确认入口，不能证明操作者身份。禁止工具代答。拒绝、无终端或写记录失败时停止。确认记录保存于用户目录 .local/share/agent-governance/approvals，供追溯，不能作为执行令牌。新任务、更换目标、扩大风险或制品变动须重新授权。R3 由负责人逐项确认，审批机制本身的改动须在原规则下单独审批。数据库、钥匙串、提交、推送等继续遵守专项规则。

执行工具按实际结果追加独立审计事件，例如验证失败且已回滚时执行以下命令。outcome 不能代替授权。

```bash
python3 -I scripts/governance/approval.py outcome deploy production --artifact "$sha256" --execution failed --verification failed --rollback passed
```

## 团队

启用前替换 CODEOWNERS 的全部占位符，覆盖实际安全、数据迁移、部署、核心验收、治理脚本和工作流目录。使用 GitHub 原生 PR Review。将 Approval policy、Spec Sync & Commit Attribution、Security Scan、Project V1 及项目已有门禁全部设为必过项，启用更新基线、驳回过时审批、CODEOWNERS、管理员同样受限，并禁止绕过。保护工作流本身，优先由组织规则强制可信版本。策略与必过项改动单独提交，先配置新保护，再切换。

审批检查仅读取目标提交的执行代码和策略。最新提交至少一名非作者批准，R3 至少两名有写权限的非作者。实际责任人由托管平台校验。高危操作路径须在基线登记或由受保护工作流实施更严格检查。首个接入 PR 缺少基线脚本时，按原流程合入可信工具后再启用新工作流。受信任维护者可在已授权的终端运行远端审计。仅使用既有凭据，不打印令牌。此命令要求 GITHUB_REPOSITORY、GITHUB_TOKEN 和读取分支保护、环境的权限，支持 GitHub.com 经典分支保护。

```bash
python3 -I scripts/governance/approval.py audit-remote "$branch" --environment production
```

## 发布

开发环境按项目规则验证。预发布个人明确授权，团队走流水线。生产默认关闭，必须有项目批准的发布流程，团队使用只允许保护分支的 production Environment，要求独立审批并禁自批。授权范围绑定目标、已验证制品摘要、旧版本和回滚条件。先做备份、校验兼容性，校验目标主机及上传后摘要，再原子切换并重启。检查运行版本、内外网健康和业务调用，失败按批准的回滚流程恢复并复验。不得通过发布执行未批准的数据迁移。记录脱敏操作、验证、执行与回滚结果。缺少可信发布入口或保护证据时仅交付方案。

团队发布流水线在上传或切换前用 jobs.<id>.uses 调用 ./.github/workflows/release-approval.yml，传入 target（staging 或 production）与 artifact_sha256，授予 contents 和 actions 的只读权限。调用方必须先验证配置和远端保护。实际发布作业通过 needs 依赖审批成功，重新计算并比较制品摘要，限制在相同提交，禁止使用 always() 继续失败的发布。审批作业不接收发布凭据。若项目将凭据绑定在 Environment，应把实际发布步骤放在同一个受保护作业内，避免跨作业传递凭据。无独立审批证据不得继续生产发布。
