import { useMemo } from "react";
import {
  isAppSlashCommandSuggestion,
  type SlashPanelScopeBucket,
  type SlashPanelScopeGroup,
} from "@/slashCommandHelpers.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type { PromptInputSuggestionItem } from "@/lib/promptInputTriggers.js";
import {
  type MentionPanelOption,
  type MentionPanelSection,
} from "@/mentions/components/MentionPanel.js";

/**
 * `/` 面板按「项目级 → 用户全局 → 插件 → 内置」拆子分组（docs/specs/slash-panel-scope-grouping.md）。
 * 分桶由 SlashCommandPlugin 完成；这里只负责标题 i18n 与空态：类别整体为空时保留单分组
 * 展示既有 loading/error/empty 状态，非空类别按来源桶渲染、空桶在分桶阶段已被剔除。
 */

const COMMAND_SCOPE_TITLE_KEYS: Record<SlashPanelScopeGroup, string> = {
  project: "chat.slash.commands.scope.project",
  user: "chat.slash.commands.scope.user",
  plugin: "chat.slash.commands.scope.plugin",
  builtin: "chat.slash.commands.scope.builtin",
};

const SKILL_SCOPE_TITLE_KEYS: Record<SlashPanelScopeGroup, string> = {
  project: "chat.slash.skills.scope.project",
  user: "chat.slash.skills.scope.user",
  plugin: "chat.slash.skills.scope.plugin",
  builtin: "chat.slash.skills.title",
};

const SUBAGENT_SCOPE_TITLE_KEYS: Record<SlashPanelScopeGroup, string> = {
  project: "chat.slash.subagents.scope.project",
  user: "chat.slash.subagents.scope.user",
  // 子智能体数量少，插件与内置在分桶阶段已合并进 builtin 桶，共用同一标题；
  // plugin 键保留仅为满足 Record 类型完整性（分桶不会产出 subagent 的 plugin 桶）。
  plugin: "chat.slash.subagents.scope.builtinPlugin",
  builtin: "chat.slash.subagents.scope.builtinPlugin",
};

function buildSuggestionOption(
  suggestion: PromptInputSuggestionItem,
  label: string,
): MentionPanelOption {
  return {
    id: suggestion.id,
    label,
    description: suggestion.description,
    content: (
      <span className="min-w-0 flex-1 flex items-center gap-2">
        <span className="truncate text-ui-base font-medium text-foreground max-w-[40%]">
          {label}
        </span>
        <span className="truncate text-ui-base text-foreground-subtlest flex-1">
          {suggestion.description}
        </span>
      </span>
    ),
  };
}

function buildCommandOption(suggestion: PromptInputSuggestionItem): MentionPanelOption {
  // 修复原因：7c20a02c71（无关的浏览器资源修复）误删了 App 操作的本地化名称，计划模式
  // 退回显示 `/plan`，违反 docs/plan-slash-command.md；App 操作按其 label 展示。
  const label = isAppSlashCommandSuggestion(suggestion) ? suggestion.label : `/${suggestion.value}`;
  return buildSuggestionOption(suggestion, label);
}

function buildScopeSections(
  prefix: string,
  buckets: readonly SlashPanelScopeBucket[],
  titleKeys: Record<SlashPanelScopeGroup, string>,
  intl: IntlInstance,
  buildOption: (suggestion: PromptInputSuggestionItem) => MentionPanelOption,
): MentionPanelSection[] {
  return buckets.map((bucket) => ({
    id: `${prefix}:${bucket.group}`,
    title: intl.formatMessage({ id: titleKeys[bucket.group] }),
    options: bucket.items.map(buildOption),
    // 分桶结果不含空桶，这里不会渲染；emptyText 为接口必填项。
    emptyText: "",
  }));
}

export function useSlashCommandMentionPanelSections(
  intl: IntlInstance,
  commandsLength: number,
  groupedCommandSuggestions: readonly SlashPanelScopeBucket[],
  groupedSkillSuggestions: readonly SlashPanelScopeBucket[],
  skillsLoading: boolean,
  skillsError: string | null,
  groupedSubagentSuggestions: readonly SlashPanelScopeBucket[],
  subagentsLoading: boolean,
  subagentsError: string | null,
): MentionPanelSection[] {
  return useMemo(() => {
    const sections: MentionPanelSection[] = [];

    if (groupedCommandSuggestions.length === 0) {
      sections.push({
        id: "commands",
        title: intl.formatMessage({ id: "chat.slash.commands.title" }),
        options: [],
        loading: false,
        emptyText:
          commandsLength === 0
            ? intl.formatMessage({ id: "chat.slash.emptyUnavailable" })
            : intl.formatMessage({ id: "chat.slash.emptyResults" }),
      });
    } else {
      sections.push(
        ...buildScopeSections(
          "commands",
          groupedCommandSuggestions,
          COMMAND_SCOPE_TITLE_KEYS,
          intl,
          buildCommandOption,
        ),
      );
    }

    if (groupedSkillSuggestions.length === 0) {
      sections.push({
        id: "skills",
        title: intl.formatMessage({ id: "chat.slash.skills.title" }),
        options: [],
        loading: skillsLoading,
        loadingText: intl.formatMessage({ id: "chat.mention.category.loading" }),
        emptyText: intl.formatMessage({ id: "chat.slash.skills.empty" }),
        errorText: skillsError,
      });
    } else {
      sections.push(
        ...buildScopeSections(
          "skills",
          groupedSkillSuggestions,
          SKILL_SCOPE_TITLE_KEYS,
          intl,
          (suggestion) => buildSuggestionOption(suggestion, `$${suggestion.value}`),
        ),
      );
    }

    if (groupedSubagentSuggestions.length === 0) {
      sections.push({
        id: "subagents",
        title: intl.formatMessage({ id: "chat.slash.subagents.title" }),
        options: [],
        loading: subagentsLoading,
        emptyText: intl.formatMessage({ id: "chat.slash.subagents.empty" }),
        errorText: subagentsError,
      });
    } else {
      sections.push(
        ...buildScopeSections(
          "subagents",
          groupedSubagentSuggestions,
          SUBAGENT_SCOPE_TITLE_KEYS,
          intl,
          (suggestion) => buildSuggestionOption(suggestion, suggestion.value),
        ),
      );
    }

    return sections;
  }, [
    commandsLength,
    groupedCommandSuggestions,
    groupedSkillSuggestions,
    groupedSubagentSuggestions,
    intl,
    skillsError,
    skillsLoading,
    subagentsError,
    subagentsLoading,
  ]);
}
