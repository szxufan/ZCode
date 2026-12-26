/**
 * 跨 open Shadow DOM 的节点归属判断。
 * 代码预览用 @pierre/diffs 渲染，行元素挂在组件内部附加的 open shadow root 里；
 * 原生 Node.contains / Element.closest 不会穿过 shadow 边界，light DOM 上的选区
 * 监听根需要沿 parentNode 上行、遇 ShadowRoot 跳到其 host 来校验选区端点归属。
 */

/** 节点是否位于 root 内部；路径可以穿过多层 open shadow root（root 自身不匹配）。 */
export function isNodeWithinRoot(node: Node | null, root: Element): boolean {
  let current: Node | null = node;
  while (current) {
    if (current === root) return true;
    // 元素到达 shadow 顶层的 parentNode 是 ShadowRoot；跳到 host 继续在 light DOM 上行。
    if (current instanceof ShadowRoot) {
      current = current.host;
      continue;
    }
    current = current.parentNode;
  }
  return false;
}
