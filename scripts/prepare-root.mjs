// 根 prepare 原来固定执行 `pnpm build:cua`。zcode-cua 的 build 是 `tsc --noEmit` 纯类型
// 检查，这使每次 `pnpm install` 都隐式依赖 tsc 能解析 hoisted node_modules。
// 修复原因：2026-12-02 windows-2022 runner 镜像上，tsc 把 @types/node 的类型入口
// realpath 到 pnpm store 的无扩展名内容文件（D:/.pnpm-store/v11/files/...，TS6231），
// install 连续 5 次失败，release v4.2.0 构建中断（run 46787617891）；同一 lockfile 在
// v4.1.0（run 46620407280）是成功的，属于 runner/工具链漂移，不是仓库代码回归。
// CI 的类型检查由 verify job 的 `pnpm typecheck`（末尾含 `tsc -p packages/zcode-cua`）
// 在同一提交上承担，install 期间不再重复；本地开发保持原有行为不变。
import { spawnSync } from "node:child_process";

if (process.env.CI === "true") {
  process.exit(0);
}

const result = spawnSync("pnpm run build:cua", {
  shell: true,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
