import type { BundledLanguage, BundledTheme } from "shiki";
import type { ReactNode, Ref, UIEventHandler } from "react";
import { useMemo, useRef } from "react";
import { cn } from "@/components/lib/utils.js";
import { MermaidBlock } from "@/components/ai-elements/mermaid-block.js";
import { CodeViewer } from "@/components/ui/code-viewer.js";
import type { CodeCommentLabels } from "@/components/ui/code-viewer.js";
import type { CodePreviewSettings } from "@/store/index.js";
import type { CodeCommentPreview, CodeCommentRange } from "@/lib/codeCommentContext.js";
import type { MarkdownSelectionTarget } from "@/lib/conversationSelectionReference.js";
import { isMermaidLanguage } from "@/lib/mermaidLanguage.js";
import { CodeSelectionTooltip } from "@/v4/CodeSelectionTooltip.js";
import type { Theme } from "@/useTheme.js";

interface CodeContentProps {
  code: string;
  language: BundledLanguage;
  codePreviewSettings: CodePreviewSettings;
  codeTheme: BundledTheme;
  /** 应用主题（store 耦合剥离）：透传给 Mermaid 预览，缺省按 "system" 兜底。 */
  theme?: Theme;
  wrapLongLines: boolean;
  firstLineNumber?: number;
  comments?: readonly CodeCommentPreview[];
  topComment?: CodeCommentPreview | null;
  topCommentShowRange?: boolean;
  topCommentNotice?: string;
  focusedRange?: CodeCommentRange | null;
  focusedLineRanges?: readonly CodeCommentRange[] | null;
  focusRequestId?: string;
  onFocusRequestApplied?: (requestId: string) => void;
  enableLineSelection?: boolean;
  enableGutterUtility?: boolean;
  labels?: Partial<CodeCommentLabels>;
  onSubmitCodeComment?: (params: {
    range: CodeCommentRange;
    selectedText: string;
    comment: string;
  }) => void;
  onDeleteCodeComment?: (commentId: string) => void;
  onScroll?: UIEventHandler<HTMLDivElement>;
  scrollContainerRef?: Ref<HTMLDivElement>;
  /** 接在内容之后、同一滚动容器里的附加内容（例如部分显示警告横条），不是代码行。 */
  footer?: ReactNode;
  className?: string;
  /** 与 Markdown 预览同款的选区路由目标；提供时正文划词展示「添加到当前任务/在辅助对话中提问」。 */
  selectionTarget?: MarkdownSelectionTarget;
  /** 选区引用的来源身份；与 Markdown 分支同式（路径缺失时用标题+内容派生）。 */
  sourceKey?: string;
  sourceTitle?: string;
  sourcePath?: string;
}

export function CodeContent({
  code,
  language,
  codePreviewSettings,
  codeTheme,
  theme,
  wrapLongLines,
  firstLineNumber,
  comments,
  topComment,
  topCommentShowRange,
  topCommentNotice,
  focusedRange,
  focusedLineRanges,
  focusRequestId,
  onFocusRequestApplied,
  enableLineSelection = false,
  enableGutterUtility = false,
  labels,
  onSubmitCodeComment,
  onDeleteCodeComment,
  onScroll,
  scrollContainerRef,
  footer,
  className,
  selectionTarget,
  sourceKey,
  sourceTitle,
  sourcePath,
}: CodeContentProps) {
  const selectionRootRef = useRef<HTMLDivElement | null>(null);
  // 选区浮层的 scopeKey：代码/语言/主题变化会让 @pierre/diffs 的 File 重挂，字号/换行/
  // 行号显示/首行行号变化会改变行内布局或行号语义；旧选区不能再路由到新内容，浮层随之重置。
  // 值收进对象内只为让 useTextSelection 按引用比较重置，不读取其内容。
  const selectionScope = useMemo(
    () => ({
      code,
      language,
      codeTheme,
      wrapLongLines,
      firstLineNumber: firstLineNumber ?? 1,
      fontSizePx: codePreviewSettings.fontSizePx,
      showLineNumbers: codePreviewSettings.showLineNumbers,
      workspaceKey: selectionTarget?.workspaceKey,
      sessionId: selectionTarget?.sessionId,
      sourceKey,
    }),
    [
      code,
      language,
      codeTheme,
      wrapLongLines,
      firstLineNumber,
      codePreviewSettings.fontSizePx,
      codePreviewSettings.showLineNumbers,
      selectionTarget?.workspaceKey,
      selectionTarget?.sessionId,
      sourceKey,
    ],
  );
  if (isMermaidLanguage(language)) {
    return (
      <div
        ref={scrollContainerRef}
        className={cn("h-full w-full overflow-auto bg-background p-4", className)}
        onScroll={onScroll}
      >
        <MermaidBlock
          code={code}
          theme={theme}
          className="min-h-full rounded-xl border border-border"
        />
        {footer}
      </div>
    );
  }

  return (
    <div ref={selectionRootRef} data-code-preview-content="true" className="h-full w-full">
      {selectionTarget && sourceKey ? (
        <CodeSelectionTooltip
          scopeKey={selectionScope}
          rootRef={selectionRootRef}
          sourceKey={sourceKey}
          sourceTitle={sourceTitle ?? sourceKey}
          sourcePath={sourcePath}
          firstLineNumber={firstLineNumber ?? 1}
          target={selectionTarget}
        />
      ) : null}
      <CodeViewer
        code={code}
        language={language}
        showLineNumbers={codePreviewSettings.showLineNumbers}
        theme={codeTheme}
        wrapLongLines={wrapLongLines}
        fontSizePx={codePreviewSettings.fontSizePx}
        firstLineNumber={firstLineNumber}
        comments={comments}
        topComment={topComment}
        topCommentShowRange={topCommentShowRange}
        topCommentNotice={topCommentNotice}
        focusedRange={focusedRange}
        focusedLineRanges={focusedLineRanges}
        focusRequestId={focusRequestId}
        onFocusRequestApplied={onFocusRequestApplied}
        enableLineSelection={enableLineSelection}
        enableGutterUtility={enableGutterUtility}
        labels={labels}
        onSubmitCodeComment={onSubmitCodeComment}
        onDeleteCodeComment={onDeleteCodeComment}
        onScroll={onScroll}
        scrollContainerRef={scrollContainerRef}
        footer={footer}
        className={className}
      />
    </div>
  );
}
