import { z } from "zod";

import type { RelayV3WorkspaceSummary } from "./payload.js";

// Relay V3 桌面被控端（device）的对外状态与 IPC 契约（P1，docs/relay-server/relay-v3-design.md §9）。
// renderer 只消费投影与发送命令；设备身份、连接与 bridge attachment 的唯一 owner 是
// main 的 relayV3DeviceManager。私钥、access/refresh token 不出现在本模块的任何类型里。

const workspaceKey = z.string().min(1).max(512);

/** renderer 同步给 main 的 workspace 目录项（按窗口全量快照同步）。 */
export const relayV3WorkspaceSyncEntry = z.object({
  workspaceKey,
  workspacePath: z.string().min(1),
  workspaceIdentity: z.string().optional(),
  /** 远程 workspace 的 logical session；本地 workspace 缺省。 */
  remoteSessionId: z.string().optional(),
  sourceServerId: z.string().optional(),
  /** Host scope 是否已可 bridge（本地 workspace ready / 远程 session attachable）。 */
  bridgeable: z.boolean(),
});
export type RelayV3WorkspaceSyncEntry = z.infer<typeof relayV3WorkspaceSyncEntry>;

export const relayV3WorkspaceSyncPayload = z.object({
  windowId: z.number().int().nonnegative(),
  workspaces: z.array(relayV3WorkspaceSyncEntry),
});
export type RelayV3WorkspaceSyncPayload = z.infer<typeof relayV3WorkspaceSyncPayload>;

export type RelayV3DesktopPhase =
  | "idle" // 未启用
  | "auth-required" // 等待 relay 账号登录（不注册、不建连）
  | "starting" // 已受理启动（注册/建连前）
  | "connecting" // 取 token / ws 握手中
  | "waiting" // 已认证，等待 terminal 配对
  | "active" // 已配对（终端可操作）
  | "error"; // 终态失败（见 failure）

export type RelayV3DesktopFailureKind =
  | "relay-unavailable"
  | "session-conflict"
  | "auth-failed"
  | "pairing-failed"
  | "device-offline"
  | "stopped";

/** renderer 可见的远控状态投影；不含 token、私钥与完整手机号。 */
export interface RelayV3DesktopStatus {
  phase: RelayV3DesktopPhase;
  /** main 已完成启动时凭据恢复；renderer 只有在此值为 true 后才能据 account 判断登录门禁。 */
  restored: boolean;
  failure?: { kind: RelayV3DesktopFailureKind; message?: string };
  /** 已登录的 relay 账号摘要（未登录为 null）。 */
  account: { phoneMasked: string } | null;
  deviceSid: string | null;
  /** 本机稳定设备标识；控制端据此标记并拒绝连接本机。 */
  deviceMid: string;
  /** 配对可用（waiting/active）后的扫码 URL；base 指向 relay 静态页（§5.3/§5.4）。 */
  qrUrl: string | null;
  /** 桌面互控带外配对密钥；只经本机状态投影展示，不进二维码/日志/设置。 */
  pairingSecret?: string | null;
  /** 本机 pairing proof 准入策略；缺省 false 为手机 Web 兼容模式。 */
  requirePairingProof: boolean;
  /** 欢迎页登录门禁是否已被用户跳过（App settings 持久化，登出不重置）。 */
  loginGateDismissed: boolean;
  /** relay endpoint origin（设置项，供 UI 展示）。 */
  relayOrigin: string | null;
}

export const RELAY_V3_DESKTOP_PHASES: readonly RelayV3DesktopPhase[] = [
  "idle",
  "auth-required",
  "starting",
  "connecting",
  "waiting",
  "active",
  "error",
];

/** 账号操作结果：业务错误以 code 透传给 UI（限流/短信不可用等），凭据不进 payload。 */
export interface RelayV3AccountActionResult {
  ok: boolean;
  /** relay 业务码（§5.1）：0 成功；RATE_LIMITED/SMS_UNAVAILABLE/LOCKED 等供 UI 分支。 */
  businessCode?: number;
  message?: string;
  phoneMasked?: string;
}

/** 启动授权：authorizeStart 颁发的一次性短 TTL 内部票据（不进日志/设置）。 */
export interface RelayV3StartTicketResult {
  ticket: string;
}

/** 服务器地址配置结果（设计 §3.5）：非法输入或 manager 已释放时失败；`changed=false` 表示归一化后与当前地址相同。 */
export type RelayV3ConfigureEndpointResult =
  | { ok: true; endpointOrigin: string; changed: boolean }
  | { ok: false; reason: "invalid-origin" | "disposed" | "unavailable" };

/**
 * 把界面录入的 relay 服务器地址归一化为 origin（`URL.origin`：去尾斜杠、主机小写、
 * 去默认端口）。必须带 http(s) 协议头且不含路径、查询、片段与凭据，否则返回 null；
 * 产出的 origin 与 AppSettings.relayV3.endpointOrigin 的校验口径一致。
 */
export function normalizeRelayV3EndpointOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.pathname !== "/" || url.search || url.hash) return null;
  return url.origin;
}

// ---------------------------------------------------------------------------
// 控制端（P4，§6）：桌面作为 terminal 连接其他电脑的状态投影与 IPC 契约。
// ---------------------------------------------------------------------------

export interface RelayV3TerminalStatus {
  phase: "idle" | "connecting" | "waiting" | "active" | "error";
  target: { deviceSid: string; name: string | null } | null;
  failure?: { message?: string };
  workspaces: RelayV3WorkspaceSummary[];
  activeBridgeCount: number;
}

/** 控制端 bridge port 投递 payload（main → renderer，随 MessagePort 一起）。 */
export interface RelayV3TerminalPortPayload {
  bridgeSessionId: string;
  workspaceKey: string;
  bridgeGeneration: number;
}
