# 按功能绑定模型（移除全局默认模型）

更新日期：2026-12-25。状态：三个阶段均已实施（含 codec v1→v2 迁移与 preferredSelection 物理删除）。

## 背景与决策

此前所有「后台用一次模型」的功能（commit message 生成、配置档 AI 生成、定时任务派发、app-control 兜底、Bots 草稿态）与新建任务草稿共享 `preferredSelection`（"本机默认模型"）。该概念有三处断裂：

1. 桌面端没有任何控件写 `defaultModelSelection`（仅 CLI TUI `/model`·`/effort` 自动记住、登录写入、legacy 导入），纯桌面用户按报错文案「请先在模型设置中选择」找不到入口。
2. `preferredSelection` 实际是 `configuredDefault → registry 首个可用模型` 的合并体，功能用到的模型对用户不可见、不可换。
3. registry-fallback 让新会话/新草稿隐式落到目录第一个模型，违背显式选择原则。

**决策**（2026-12 与用户对齐）：删除全局默认模型与目录初始推荐；改为「模型设置页按功能绑定模型，不绑定就不允许使用」；主会话不设全局绑定，由 Composer 显式选择 + per-workspace Recent 承担。

## 功能清单与 FeatureId

| FeatureId | 功能 | 未绑定时的行为 |
| --- | --- | --- |
| `git-commit-message` | Git 提交信息 AI 生成 | 生成入口报稳定错误码，文案指引到模型设置的「功能模型」分区 |
| `agent-prompt-draft` | 系统提示词配置档 AI 生成/修改（设置页） | AI 按钮禁用并提示先绑定 |
| `app-control-session` | 扩展 app-control 建会话/发消息，`input.model` 缺省时兜底 | 报 `SessionControlError("unavailable")`，文案指引绑定或显式传 model |

不在功能绑定范围内的用模型场景（维持各自显式机制，删除 preferred 回退即可）：

- **主会话**：Composer 工具栏显式选择；per-workspace Recent（localStorage）做跨会话记忆；无选择时发送阻断且必须有可见提示（不得静默禁用）。
- **定时任务**：per-automation 表单内选择（保存时必填）；派发时无持久化选择报错，要求编辑该任务补选。
- **Bots**：per-bot 模型配置（`/model`、`model.set`）；草稿态未配置显示 "-"，首发报错要求配置。
- **子智能体**：per-agent `modelSelectionOverride` + 内置 Flash 系统规则（显式规则，非用户默认，保留）。

FeatureId 联合类型与运行时校验定义在 `packages/shared`，存储层按 key 白名单拒绝未知功能。

## 存储与唯一所有者

- 存储：`provider_config.json`（本机 Personal Provider Config）新字段 `featureModelSelections: Record<FeatureId, ModelSelection>`。模型选择事实继续走 provider 配置文件（原子写、文件锁、revision=canonical sha256、1s 轮询变更通知），不进 settings.json。
- 唯一写入路径：`IModelSelectionService.setFeatureSelection(featureId, selection | null)`（`null` 清除绑定）。UI 与消费方不得直写文件。
- 读取：`ModelSelectionView.featureSelections`（`getView()` 投影；绑定失效不在 View 层过滤，由消费方/展示层用 `selectionIssue` 判定并提示重选，与 automation 表单同一先例）。

事件顺序：UI 选择 → `setFeatureSelection` → repository `update()`（原子写）→ revision 变化 → `onDidChange` → 订阅方 View 重读。无第二写入路径；远端 workspace 的 Host 读远端机器自己的 provider_config（远程分发信封随阶段 3 携带 `featureModelSelections`），本机设置页固定写本机 Host，与共享设置的本机边界一致。

## 配置档 AI 的取消语义（随本 spec 一并生效）

- `generateAgentPromptDraft` 透传 `signal`；传 signal 时服务层自动生成 `operationId` 并在 abort 时发送 `workspaceCancelGenerateText`（复用 `generateWorkspaceText` 既有机制）。
- UI：pending 期间显示「停止」按钮；AbortError 视为用户主动取消，不展示为错误；正文编辑与「取消草稿」不再因 pending 锁定（异步回填前已有 stale 草稿校验，安全）。

## 阶段划分

1. **阶段 1**：功能绑定存储/服务/UI 落地；commit message、配置档 AI（含取消修复）、app-control 三个消费方切换到绑定。
2. **阶段 2**：Composer 种子链、automation 派发、Bots 草稿、CLI（TUI 自动记住、登录写入、legacy 导入、`--model main` 别名、新会话初始链）全部去掉 preferred 回退；新会话未绑定时发送报 "Select a model before sending a message"。
3. **阶段 3**：物理删除 `defaultModelSelection`（codec schemaVersion v1→v2 迁移丢弃，防 `.strict()` 解码失败丢配置）、`configuredDefaultSource` 注入链、`resolveInitialModelSelection`、`ModelSelectionView.preferredSelection`；远程分发信封与空配置判断同步更新；死文案清理。

会话模型被删除后的恢复链（`last-used → catalog first`）是恢复语义而非初始默认，保留。

## 验收场景

1. 模型设置出现「功能模型」分区（三行）；选择持久化到 `provider_config.json`，重启后保留；清除绑定写 `null`。
2. 绑定的模型被删除/不可用：分区行内显示失效态并可重选，不影响其他行。
3. 配置档 AI：未绑定时按钮禁用并有指引；绑定后可用并显示将使用的模型；生成中「停止」立即中断且可继续编辑，中断不算错误。
4. commit message 生成：未绑定时报稳定错误码，文案指引到模型设置。
5. app-control：`input.model` 缺省且未绑定时报错；显式传 model 或绑定后正常。
6. Composer：新 workspace 首条消息前未选模型时发送阻断，且有可见提示（非静默禁用）。
7. 老版本 `provider_config.json`（含 `defaultModelSelection`）：升级后 provider/model 配置完好，默认字段被迁移丢弃。
8. CLI：`/model`、`/effort` 切换不再持久化默认；新会话未选模型发送报 "Select a model before sending a message"；`--model main` 报模型不存在。
