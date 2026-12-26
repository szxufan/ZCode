// `/` 面板按来源分组（docs/specs/slash-panel-scope-grouping.md）：
// 命令/技能/子智能体的建议先按匹配过滤，再按「项目级 → 用户全局 → 插件 → 内置」稳定分桶。
import { describe, expect, it } from "vitest";
import type { AgentSummary, SkillSummary, ZCodeSlashCommand } from "@zcode/shared";
import {
  buildAppSlashCommandSuggestions,
  buildSkillSuggestions,
  buildSlashSuggestions,
  buildSubagentSuggestions,
  getSlashSuggestionScopeGroup,
  groupSlashSuggestionsByScope,
  type SlashPanelScopeGroup,
} from "@/slashCommandHelpers.js";

function slashCommand(overrides: Partial<ZCodeSlashCommand> & { name: string }): ZCodeSlashCommand {
  return { description: `${overrides.name} 描述`, ...overrides };
}

function skill(overrides: Partial<SkillSummary> & { name: string; scope: SkillSummary["scope"] }) {
  return {
    id: `glm:${overrides.scope}:${overrides.name}`,
    description: `${overrides.name} 描述`,
    path: `C:/skills/${overrides.name}`,
    ...overrides,
  } as SkillSummary;
}

function agent(overrides: Partial<Pick<AgentSummary, "scope" | "source">> & { name: string }) {
  return {
    id: `agent-${overrides.name}`,
    description: `${overrides.name} 描述`,
    path: `C:/agents/${overrides.name}`,
    enabled: true,
    ...overrides,
  } as Pick<
    AgentSummary,
    "id" | "name" | "description" | "path" | "scope" | "source" | "enabled" | "modelSelection"
  >;
}

describe("groupSlashSuggestionsByScope", () => {
  it("命令：按「项目 → 用户 → 插件 → 内置」分桶，桶内保持传入顺序", () => {
    const suggestions = [
      ...buildSlashSuggestions([
        slashCommand({ name: "init", source: "builtin", scope: "builtin" }),
        slashCommand({ name: "deploy", source: "custom", scope: "project" }),
        slashCommand({ name: "ship", source: "custom", scope: "user" }),
        slashCommand({ name: "loop", source: "custom", scope: "plugin" }),
        slashCommand({ name: "audit", source: "custom", scope: "project" }),
      ]),
      ...buildAppSlashCommandSuggestions([
        { value: "side", description: "辅助对话", run: () => {} },
      ]),
    ];

    const buckets = groupSlashSuggestionsByScope(suggestions, "command");
    expect(buckets.map((bucket) => bucket.group)).toEqual(["project", "user", "plugin", "builtin"]);
    expect(buckets[0]?.items.map((item) => item.value)).toEqual(["deploy", "audit"]);
    expect(buckets[1]?.items.map((item) => item.value)).toEqual(["ship"]);
    expect(buckets[2]?.items.map((item) => item.value)).toEqual(["loop"]);
    expect(buckets[3]?.items.map((item) => item.value)).toEqual(["init", "side"]);
  });

  it("命令：旧 Agent 无 scope 时按 source 回退（builtin → builtin，custom → user）", () => {
    const suggestions = buildSlashSuggestions([
      slashCommand({ name: "goal", source: "builtin" }),
      slashCommand({ name: "review", source: "custom" }),
      slashCommand({ name: "legacy", source: undefined }),
    ]);
    expect(suggestions.map((item) => getSlashSuggestionScopeGroup(item, "command"))).toEqual([
      "builtin",
      "user",
      "user",
    ]);
  });

  it("技能：workspace → 项目、user → 用户、plugin → 插件", () => {
    const suggestions = buildSkillSuggestions([
      skill({ name: "plugin-skill", scope: "plugin" }),
      skill({ name: "user-skill", scope: "user" }),
      skill({ name: "workspace-skill", scope: "workspace" }),
    ]);

    const buckets = groupSlashSuggestionsByScope(suggestions, "skill");
    expect(buckets.map((bucket) => bucket.group)).toEqual(["project", "user", "plugin"]);
    expect(buckets[0]?.items.map((item) => item.value)).toEqual(["workspace-skill"]);
    expect(buckets[1]?.items.map((item) => item.value)).toEqual(["user-skill"]);
    expect(buckets[2]?.items.map((item) => item.value)).toEqual(["plugin-skill"]);
  });

  it("子智能体：workspace → 项目、user → 用户、插件与内置合并为同一内置与插件组", () => {
    const suggestions = buildSubagentSuggestions([
      agent({ name: "explore", scope: "built-in", source: "built-in" }),
      agent({ name: "reviewer", scope: "user", source: "user" }),
      agent({ name: "workspace-agent", scope: "workspace", source: "user" }),
      agent({ name: "plugin-agent", scope: "user", source: "plugin" }),
    ]);

    // 逻辑归组仍区分 plugin 与 builtin，锁定 spec 的归组依据（plugin 判定先于 user）。
    expect(suggestions.map((item) => getSlashSuggestionScopeGroup(item, "subagent"))).toEqual([
      "builtin",
      "user",
      "project",
      "plugin",
    ]);

    // 展示分桶把 plugin 并入 builtin 桶：两桶共用同一标题，拆开会产生重复组头。
    const buckets = groupSlashSuggestionsByScope(suggestions, "subagent");
    expect(buckets.map((bucket) => bucket.group)).toEqual(["project", "user", "builtin"]);
    expect(buckets[0]?.items.map((item) => item.value)).toEqual(["workspace-agent"]);
    expect(buckets[1]?.items.map((item) => item.value)).toEqual(["reviewer"]);
    expect(buckets[2]?.items.map((item) => item.value)).toEqual(["explore", "plugin-agent"]);
  });

  it("空桶不出现在分桶结果里；空列表返回空数组", () => {
    const suggestions = buildSlashSuggestions([
      slashCommand({ name: "deploy", source: "custom", scope: "project" }),
    ]);
    expect(
      groupSlashSuggestionsByScope(suggestions, "command").map((bucket) => bucket.group),
    ).toEqual(["project"]);
    expect(groupSlashSuggestionsByScope([], "command")).toEqual([]);
  });

  it("分桶顺序常量与 SlashPanelScopeGroup 一致", () => {
    const order: readonly SlashPanelScopeGroup[] = ["project", "user", "plugin", "builtin"];
    const groups = new Set<SlashPanelScopeGroup>();
    for (const command of [
      slashCommand({ name: "a", source: "custom", scope: "project" }),
      slashCommand({ name: "b", source: "custom", scope: "user" }),
      slashCommand({ name: "c", source: "custom", scope: "plugin" }),
      slashCommand({ name: "d", source: "builtin", scope: "builtin" }),
    ]) {
      for (const item of buildSlashSuggestions([command])) {
        groups.add(getSlashSuggestionScopeGroup(item, "command"));
      }
    }
    expect([...groups].sort((left, right) => order.indexOf(left) - order.indexOf(right))).toEqual([
      ...order,
    ]);
  });
});
