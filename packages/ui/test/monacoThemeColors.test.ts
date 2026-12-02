import { describe, expect, it } from "vitest";

import { buildMonacoThemeColors } from "@/preview-pane/monacoThemeColors.js";

// 回归背景：早期实现从 getComputedStyle(document.body) 推导编辑器底色与文字色，
// 但 body 按 vibrancy 设计恒为透明且无全局文字色，深色主题下文字色解析成 UA 默认
// rgb(0, 0, 0)，恰好"黑字黑底"（docs/file-preview-inline-editing.md 的就地编辑功能）。
// 色板改为纯函数固定值后，这里守护两条不变量：随主题正确取底色/文字色，且两套主题
// 的底色与文字色始终保持明暗对比，防止未来调色板改动再次引入同类问题。

/** 简化相对亮度：hex 转 [0,1] 灰度近似，足够区分明暗，不追求 WCAG 精度。 */
function luminance(hex: string): number {
  const match = hex.match(/^#([0-9a-f]{6})$/i);
  if (!match) throw new Error(`测试色值必须是 6 位 hex，收到 ${hex}`);
  const value = Number.parseInt(match[1]!, 16);
  const [red, green, blue] = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
}

describe("buildMonacoThemeColors", () => {
  it("深色主题：深底浅字", () => {
    const colors = buildMonacoThemeColors(true);
    expect(colors["editor.background"]).toBe("#1e1e1e");
    expect(colors["editor.foreground"]).toBe("#e5e5e5");
    expect(colors["editorCursor.foreground"]).toBe("#e5e5e5");
  });

  it("浅色主题：白底深字", () => {
    const colors = buildMonacoThemeColors(false);
    expect(colors["editor.background"]).toBe("#ffffff");
    expect(colors["editor.foreground"]).toBe("#1a1a1a");
    expect(colors["editorCursor.foreground"]).toBe("#1a1a1a");
  });

  it("两套主题的底色/文字色都保持明暗对比（防再次黑字黑底）", () => {
    for (const dark of [true, false]) {
      const colors = buildMonacoThemeColors(dark);
      const background = luminance(colors["editor.background"]!);
      const foreground = luminance(colors["editor.foreground"]!);
      if (dark) {
        expect(background).toBeLessThan(foreground);
      } else {
        expect(background).toBeGreaterThan(foreground);
      }
    }
  });

  it("选区、行号等辅助色也随主题成对提供，无 undefined 槽位", () => {
    for (const dark of [true, false]) {
      const colors = buildMonacoThemeColors(dark);
      for (const [name, value] of Object.entries(colors)) {
        expect(value, name).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });
});
