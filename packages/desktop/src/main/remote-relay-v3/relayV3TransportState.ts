import type {
  RelayV3DesktopFailureKind,
  RelayV3TransportState,
} from "@zcode/shared/remote-relay-v3";

// device transport 状态到 manager 动作的纯映射；secret/transport 的实际清理仍由 owner 执行。

export type RelayV3DeviceTransportAction =
  | { type: "waiting" }
  | { type: "active" }
  | { type: "reregister" }
  | { type: "auth-required" }
  | { type: "error"; kind: RelayV3DesktopFailureKind; message?: string };

export function resolveRelayV3DeviceTransportAction(
  state: RelayV3TransportState,
  reregisteredSinceStart: boolean,
): RelayV3DeviceTransportAction | null {
  if (state.phase === "waiting") return { type: "waiting" };
  if (state.phase === "matched") return { type: "active" };
  if (state.phase !== "failed" || !state.failure) return null;
  if (state.failure.kind === "pairing-failed") {
    return { type: "error", kind: "pairing-failed", message: state.failure.message };
  }
  if (state.failure.kind === "auth-failed" && !reregisteredSinceStart) {
    return { type: "reregister" };
  }
  if (state.failure.kind === "auth-required") return { type: "auth-required" };
  return { type: "error", kind: state.failure.kind, message: state.failure.message };
}
