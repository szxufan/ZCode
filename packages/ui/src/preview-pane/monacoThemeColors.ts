/**
 * Monaco 主题色板：纯函数，不依赖 monaco 运行时。
 * 独立成文件的目的是让单测可以直接导入，而不必静态加载 monacoEditorRuntime
 * （它静态 import monaco 与 ?worker，只能留在编辑态动态加载路径上）。
 */

/**
 * bugfix 依据：早期实现从 getComputedStyle(document.body) 推导编辑器底色与文字色，
 * 但应用按 vibrancy 设计把 html/body/#root 恒置 `background: transparent`（styles.css），
 * body 也没有全局文字色（各组件自行用 text-foreground 等工具类上色），计算值只能是
 * rgba(0, 0, 0, 0) 与 UA 默认 rgb(0, 0, 0)：底色退回 fallback 尚可，文字色却解析成功，
 * 深色主题下恰好生成"黑字黑底"（浅色主题白底黑字碰巧正常，合入时未暴露）。
 * 因此底色/文字色不再读 CSS，直接绑定主题布尔值；行号、选区等沿用 DESIGN 中性色。
 * 见 docs/file-preview-inline-editing.md「编辑态与渲染策略」。
 */
export function buildMonacoThemeColors(dark: boolean): Record<string, string> {
  return {
    "editor.background": dark ? "#1e1e1e" : "#ffffff",
    "editor.foreground": dark ? "#e5e5e5" : "#1a1a1a",
    "editorLineNumber.foreground": dark ? "#6b7280" : "#9ca3af",
    "editorLineNumber.activeForeground": dark ? "#d1d5db" : "#374151",
    "editor.selectionBackground": dark ? "#264f78" : "#add6ff",
    "editorWidget.border": dark ? "#333333" : "#e5e7eb",
    "editorCursor.foreground": dark ? "#e5e5e5" : "#1a1a1a",
  };
}
