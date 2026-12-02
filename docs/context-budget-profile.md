# 小窗口模型自动精简上下文（Context Budget Profile）

## 背景

ZCode 的自动压缩阈值按 `contextWindow` 计算，但固定开销（system prompt、工具 schema、skills 列表）
不属于消息历史，compact 无法缩减。原先的公式在小窗口上会退化：

```text
outputReserve = min(maxOutput, max(21_000, floor(window * 0.08)))
threshold     = max(0, window - outputReserve - 13_000)
```

`32K` 窗口且输出上限不小于 `21K` 时，阈值直接为 `0`，等于每个 model step 都触发压缩；
`64K` 窗口阈值只有 `30K`，而固定前缀往往已经占掉一半以上。与此同时，单次工具结果默认允许
`100KB`（约 33K token），128K 窗口下一次工具结果加一次续轮就可能触发压缩。

## 产品规则

- 上下文模式只由当前模型的 `properties.contextWindow` 推导，不新增用户开关，不新增模型手写标记。
- `contextWindow` 未知或 `>= 250_000` 时为 `standard`，行为与现有版本一致。
- `contextWindow < 250_000` 时为 `slim`，按窗口再分三档：
  - `128K <= window < 250K`：`light`
  - `64K <= window < 128K`：`balanced`
  - `window < 64K`：`aggressive`
- 档位是纯函数结果，每次从当前模型事实重新计算；模型切换或 provider registry 热更新后自动跟随，
  不持久化、不缓存、不产生第二份状态。
- 工具延迟加载只在 slim 下自动启用：配置为 `off` 时升级为 `local`；显式 `local` / `native` 保持。
  模型不支持 tool call 时仍回退 `off`。

## 预算

### 自动压缩

```ts
baseReserve   = max(21_000, floor(window * 0.08))
outputReserve = min(maxOutput ?? 32_000, baseReserve, floor(window * 0.35))
buffer        = window < 128_000
  ? min(13_000, max(2_000, floor(window * 0.10)))
  : 13_000
threshold     = max(0, window - outputReserve - buffer)
```

| window / maxOutput | reserve | buffer | threshold |
| ------------------ | ------: | -----: | --------: |
| 32K / 8K           |      8K |   3.2K |     20.8K |
| 32K / 16K          |   11.2K |   3.2K |     17.6K |
| 64K / 32K          |     21K |   6.4K |     36.6K |
| 128K / 32K         |     21K |    13K |       94K |
| 200K / 32K         |     21K |    13K |      166K |
| 1M / 128K          |     80K |    13K |      907K |

128K 及以上数值与旧实现一致；只有 `< 128K` 的 reserve 上限与 buffer 缩放生效。

### 工具输出

单个工具结果最多占自动压缩阈值的 10%，按 `estimateMessageTokens` 的 3 字符/token 反推字节预算：

```ts
resultBudgetBytes = slim
  ? clamp(8_192, floor(threshold * 3 * 0.10), 100_000)
  : 100_000
readDefaultMaxLines = slim
  ? clamp(200, floor(resultBudgetBytes / 32), 2_000)
  : 2_000
```

| window | threshold | result budget | Read 默认行数 |
| ------ | --------: | ------------: | ------------: |
| 32K    |     20.8K |           8KB |         ~250 |
| 64K    |     36.6K |          11KB |         ~350 |
| 128K   |       94K |          28KB |         ~900 |
| 200K   |      166K |          50KB |        ~1500 |
| >=250K |      现状 |          100KB |         2,000 |

工具结果只是在模型可见边界收紧；Bash 等工具的完整输出仍按既有 artifact/持久化策略保留。
CUA 保护帧、媒体预算和 `isModelContentBounded` 的工具结果不走该 clamp。

### 固定上下文

| 层 | light | balanced | aggressive |
| --- | --- | --- | --- |
| 工具 schema | 自动 local tool search | 同左 | 同左 |
| skills listing 预算 | 12,000 字符 | 8,000 字符 | 4,000 字符 |
| Desktop 上下文段 | 保留 | 跳过 | 跳过 |
| Finishing work / Memory notes | 保留 | 保留 | 跳过 |
| microcompact | 保持配置（默认关） | 默认开启，保留最近 3 条 | 默认开启，保留最近 2 条 |
| compact 文件补回 | 5 个 / 5K / 50K | 3 个 / 3K / 20K | 2 个 / 2K / 8K |

身份、行为规范、权限、工具规则、AGENTS.md、环境和日期段始终保留。skills 预算取
`min(用户配置 skills.metadataBudget, 档位值)`，超预算时沿用现有「降级为名称列表」逻辑。

## 状态与顺序

```text
ModelSelected / turn model
  -> resolveContextBudgetProfile(window, maxOutput)
     -> compact policy
     -> context builder（section + skills 预算）
     -> tool exposure（effective tool search mode）
     -> tool executor（result budget / Read 默认行数）
     -> context_usage 日志 + UI 档位标识
```

- 唯一事实源是当前 `Model` 的 `properties.contextWindow` 与 `optionSpecs.maxOutputTokens.max`。
- 不新增 runtime 字段；所有消费者调用同一个纯函数。
- prompt snapshot 优先：已发送的 system 前缀不因容量热更新重写；提示词裁剪在下一个前缀边界
  （新会话、换模型、compact 清除快照后）生效。
- `desktop-continuous` 与 `web-remote-replayable` 使用同一份 CLI 预算结果；不新增协议字段。

## 验收矩阵

| Case | Setup | Action | Assertion |
| --- | --- | --- | --- |
| CBP-01 | 32K 窗口、输出上限 16K | 计算 profile | threshold > 0，不再每个 step 触发压缩 |
| CBP-02 | 64K 窗口 | 计算 profile | reserve 21K、buffer 6.4K、threshold 36.6K |
| CBP-03 | 128K / 200K / 1M | 计算 profile | 与旧公式数值一致 |
| CBP-04 | 250K 与未知窗口 | 计算 profile | standard，工具 schema 与输出预算不裁剪 |
| CBP-05 | slim + 配置 `off` | 构建请求 | tool search 升级为 local，核心工具常驻 |
| CBP-06 | slim + 显式 `native` / `local` | 构建请求 | 保持用户选择；不支持时回退 off |
| CBP-07 | 128K 窗口 | 大工具结果 | 模型可见结果不超过 28KB，完整输出仍可 artifact 恢复 |
| CBP-08 | aggressive | 构建 system prompt | Desktop、Finishing work、Memory notes 不出现；身份与权限段保留 |
| CBP-09 | aggressive / balanced | 压缩后 | 文件补回与 microcompact 保留数符合档位表 |
| CBP-10 | 同会话 200K -> 32K 热更新 | 下一请求 | profile 跟随；已发送 system 前缀保持快照，不重写 |

## 非目标

- 不接入 provider/server 侧 compaction。
- 不新增用户可见的精简开关或模型手动标记。
- 不改变 compact summary 语义、UI compaction divider、任务快照或远控投递。
- 不升级 tokenizer；仍使用 `zcode.estimateTokens.v1`。
- 不修正内置 catalog 的 `.*` 兜底（默认 1M）；缺少窗口声明的模型仍按 1M 走 standard。
