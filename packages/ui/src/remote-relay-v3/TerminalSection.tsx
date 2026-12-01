import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  isValidRelayV3PairingSecret,
  relayV3DeviceFingerprint,
  type RelayV3Device,
} from "@zcode/shared/remote-relay-v3";

import { Input } from "@/components/ui/input.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useRelayV3Terminal } from "./useRelayV3Terminal.js";

// 控制端设备切换器（P4，§6）：选中态仅控制端本地。
// 指纹核对绑定到具体设备，避免全局输入框误导为所有设备共享同一指纹。

export function TerminalSection({ selfDeviceMid }: { selfDeviceMid: string | null }) {
  const { intl } = useZCodeIntl();
  const terminal = useRelayV3Terminal();
  const [busy, setBusy] = useState(false);
  const [pendingDevice, setPendingDevice] = useState<RelayV3Device | null>(null);
  const [expectedFingerprint, setExpectedFingerprint] = useState("");
  const [pairingSecret, setPairingSecret] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const refreshRef = useRef(terminal.refresh);
  refreshRef.current = terminal.refresh;
  useEffect(() => {
    if (terminal.supported) {
      void refreshRef.current();
    }
  }, [terminal.supported]);

  const online = useMemo(
    () => terminal.devices.filter((device) => device.online),
    [terminal.devices],
  );

  const clearPending = useCallback(() => {
    setPendingDevice(null);
    setExpectedFingerprint("");
    setPairingSecret("");
  }, []);

  if (!terminal.supported) {
    return null;
  }

  const connected = terminal.status?.phase === "active" || terminal.status?.phase === "waiting";

  return (
    <section className="flex flex-col gap-3" data-testid="relay-v3-terminal-section">
      <h3 className="text-ui-lg font-semibold text-foreground">
        {intl.formatMessage({ id: "settings.remoteControl.terminal.title" })}
      </h3>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={terminal.refreshing}
          onClick={() => void terminal.refresh()}
        >
          {intl.formatMessage({ id: "settings.remoteControl.terminal.refresh" })}
        </Button>
        {connected ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await terminal.disconnect();
              setBusy(false);
            }}
          >
            {intl.formatMessage({ id: "settings.remoteControl.terminal.disconnect" })}
          </Button>
        ) : null}
        {terminal.status?.target ? (
          <span
            className="text-ui-sm text-foreground-subtle"
            data-testid="relay-v3-terminal-target"
          >
            {intl.formatMessage(
              { id: "settings.remoteControl.terminal.status" },
              {
                name: terminal.status.target.name ?? terminal.status.target.deviceSid,
                phase: terminal.status.phase,
              },
            )}
          </span>
        ) : null}
      </div>
      {terminal.listError ? (
        <p className="text-ui-sm text-destructive">{terminal.listError}</p>
      ) : null}
      {notice ? (
        <p className="text-ui-sm text-destructive" data-testid="relay-v3-terminal-notice">
          {notice}
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        {online.length === 0 ? (
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.remoteControl.terminal.empty" })}
          </p>
        ) : null}
        {online.map((device) => {
          const isSelf = selfDeviceMid !== null && device.device_mid === selfDeviceMid;
          return (
            <div key={device.device_sid} className="flex items-center gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui-base">
                  {device.meta?.name || device.device_mid}
                </span>
                <span className="block truncate text-ui-xs text-foreground-subtle">
                  {intl.formatMessage(
                    { id: "settings.remoteControl.terminal.fingerprint" },
                    { fingerprint: relayV3DeviceFingerprint(device.public_key) ?? "—" },
                  )}
                </span>
              </span>
              {isSelf ? (
                <span
                  className="rounded-full border border-border px-2 py-0.5 text-ui-xs text-foreground-subtle"
                  data-testid={`relay-v3-terminal-self-${device.device_sid}`}
                >
                  {intl.formatMessage({ id: "settings.remoteControl.terminal.thisDevice" })}
                </span>
              ) : null}
              <Button
                type="button"
                size="sm"
                disabled={busy || isSelf}
                data-testid={`relay-v3-terminal-connect-${device.device_sid}`}
                onClick={() => {
                  setNotice(null);
                  setExpectedFingerprint("");
                  setPairingSecret("");
                  setPendingDevice(device);
                }}
              >
                {intl.formatMessage({ id: "settings.remoteControl.terminal.connect" })}
              </Button>
            </div>
          );
        })}
      </div>
      {pendingDevice ? (
        <div
          className="flex flex-col gap-2 rounded-lg border border-border p-3"
          data-testid="relay-v3-terminal-confirm"
        >
          <p className="text-ui-base font-semibold">
            {intl.formatMessage(
              { id: "settings.remoteControl.terminal.confirmTitle" },
              { name: pendingDevice.meta?.name || pendingDevice.device_mid },
            )}
          </p>
          <p className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.remoteControl.terminal.fingerprint" },
              { fingerprint: relayV3DeviceFingerprint(pendingDevice.public_key) ?? "—" },
            )}
          </p>
          <Input
            size="lg"
            value={expectedFingerprint}
            onChange={(event) => setExpectedFingerprint(event.target.value.toLowerCase())}
            placeholder="0123456789abcdef"
            inputMode="text"
            maxLength={16}
            spellCheck={false}
            aria-label={intl.formatMessage({
              id: "settings.remoteControl.terminal.expectedFingerprint",
            })}
            data-testid="relay-v3-terminal-expected-fingerprint"
          />
          <p className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.remoteControl.terminal.fingerprintHint" })}
          </p>
          <Input
            size="lg"
            value={pairingSecret}
            onChange={(event) => setPairingSecret(event.target.value.trim())}
            placeholder={intl.formatMessage({
              id: "settings.remoteControl.terminal.pairingSecretPlaceholder",
            })}
            inputMode="text"
            maxLength={43}
            spellCheck={false}
            aria-label={intl.formatMessage({ id: "settings.remoteControl.terminal.pairingSecret" })}
            data-testid="relay-v3-terminal-pairing-secret"
            className="font-mono"
          />
          <p className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.remoteControl.terminal.pairingSecretHint" })}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy}
              data-testid="relay-v3-terminal-confirm-connect"
              onClick={async () => {
                // 与 main 侧 `expectedFingerprint.toLowerCase()` 保持一致：keyId 输出小写 hex，
                // 粘贴大写指纹不能误报 mismatch。
                const expected = expectedFingerprint.trim().toLowerCase();
                if (expected) {
                  const actual = relayV3DeviceFingerprint(pendingDevice.public_key);
                  if (!actual || actual !== expected) {
                    setNotice(
                      intl.formatMessage({ id: "settings.remoteControl.terminal.keyMismatch" }),
                    );
                    return;
                  }
                }
                if (!isValidRelayV3PairingSecret(pairingSecret)) {
                  setNotice(
                    intl.formatMessage({
                      id: "settings.remoteControl.terminal.invalidPairingSecret",
                    }),
                  );
                  return;
                }
                setNotice(null);
                setBusy(true);
                const result = await terminal.connect(
                  pendingDevice.device_sid,
                  pairingSecret,
                  pendingDevice.public_key,
                  expected || undefined,
                );
                setBusy(false);
                if (result.ok) {
                  clearPending();
                } else {
                  setNotice(
                    intl.formatMessage({
                      id:
                        result.reason === "fingerprint-mismatch"
                          ? "settings.remoteControl.terminal.keyMismatch"
                          : result.reason === "invalid-pairing-secret"
                            ? "settings.remoteControl.terminal.invalidPairingSecret"
                            : "settings.remoteControl.terminal.connectFailed",
                    }),
                  );
                }
              }}
            >
              {intl.formatMessage({ id: "settings.remoteControl.terminal.confirmConnect" })}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              data-testid="relay-v3-terminal-confirm-cancel"
              onClick={clearPending}
            >
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
          </div>
        </div>
      ) : null}
      {connected && terminal.status?.workspaces.length === 0 ? (
        <p
          className="text-ui-sm text-foreground-subtle"
          data-testid="relay-v3-terminal-workspaces-empty"
        >
          {intl.formatMessage({ id: "settings.remoteControl.terminal.noWorkspaces" })}
        </p>
      ) : null}
      {terminal.status?.workspaces && terminal.status.workspaces.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.remoteControl.terminal.workspaces" })}
          </p>
          {terminal.status.workspaces
            .filter((workspace) => workspace.bridgeable)
            .map((workspace) => (
              <div key={workspace.workspace_key} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-ui-base">
                  {workspace.workspace_key}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await terminal.openWorkspace(workspace.workspace_key);
                    setBusy(false);
                  }}
                >
                  {intl.formatMessage({ id: "settings.remoteControl.terminal.open" })}
                </Button>
              </div>
            ))}
        </div>
      ) : null}
    </section>
  );
}
