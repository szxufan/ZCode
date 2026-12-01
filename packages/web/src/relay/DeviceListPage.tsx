import { useMemo } from "react";

import { relayV3DeviceFingerprint, type RelayV3Device } from "@zcode/shared/remote-relay-v3";

import type { WebStringKey } from "../i18n.js";

type Translate = (key: WebStringKey, params?: Record<string, string | number>) => string;

// 手机设备列表：每台设备单独确认指纹，避免一个全局输入框暗示所有设备共享指纹。

export function DeviceListPage({
  t,
  devices,
  error,
  refreshing,
  onRefresh,
  onSelect,
  pendingDevice,
  expectedFingerprint,
  onExpectedFingerprintChange,
  onConfirm,
  onCancel,
  onLogout,
  account,
}: {
  t: Translate;
  devices: RelayV3Device[] | null;
  error: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  onSelect: (device: RelayV3Device) => void;
  pendingDevice: RelayV3Device | null;
  expectedFingerprint: string;
  onExpectedFingerprintChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  onLogout: () => void;
  account: { account: { phone_masked: string } } | null;
}) {
  const online = (devices ?? []).filter((device) => device.online);
  const offline = (devices ?? []).filter((device) => !device.online);
  const grouped = useMemo(() => groupByMid(offline), [offline]);

  return (
    <div className="app-shell">
      <div className="app-header">
        <div className="app-title">
          <span className="logo-dot">Z</span>
          {t("app.title")}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {account ? <span className="status-pill">{account.account.phone_masked}</span> : null}
          <button type="button" className="button-ghost" onClick={onLogout}>
            {t("common.logout")}
          </button>
        </div>
      </div>
      <p className="error-text" data-testid="devices-browser-warning">
        {t("devices.browserSecurityWarning")}
      </p>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h1 className="section-title">{t("devices.title")}</h1>
        <button
          type="button"
          className="button button-secondary"
          disabled={refreshing}
          onClick={onRefresh}
        >
          {refreshing ? "…" : t("devices.refresh")}
        </button>
      </div>
      {error ? (
        <p className="error-text" style={{ padding: "0 4px" }}>
          {error}
        </p>
      ) : null}
      {pendingDevice ? (
        <div className="card" style={{ padding: 16 }} data-testid="devices-confirm">
          <p className="section-title">
            {t("devices.confirmTitle", {
              name: pendingDevice.meta?.name || t("devices.unnamed"),
            })}
          </p>
          <p className="hint-text">
            {t("devices.fingerprint", {
              fingerprint: relayV3DeviceFingerprint(pendingDevice.public_key) ?? "—",
            })}
          </p>
          <label className="field-label" htmlFor="relay-expected-fingerprint">
            {t("devices.expectedFingerprint")}
          </label>
          <input
            id="relay-expected-fingerprint"
            className="input"
            value={expectedFingerprint}
            onChange={(event) => onExpectedFingerprintChange(event.target.value.toLowerCase())}
            placeholder="0123456789abcdef"
            inputMode="text"
            maxLength={16}
            autoComplete="off"
            spellCheck={false}
          />
          <p className="hint-text">{t("devices.fingerprintHint")}</p>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="button"
              onClick={onConfirm}
              data-testid="devices-confirm-connect"
            >
              {t("devices.confirmConnect")}
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={onCancel}
              data-testid="devices-confirm-cancel"
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : null}
      {!devices && !error ? (
        <div className="connect-stage">
          <div className="spinner" />
        </div>
      ) : null}
      {devices && devices.length === 0 ? (
        <div className="card" style={{ padding: 24 }}>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 15, fontWeight: 600 }}>{t("devices.empty")}</div>
            <p className="hint-text">{t("devices.emptyHint")}</p>
          </div>
        </div>
      ) : null}
      {online.length > 0 ? (
        <>
          <div className="row-group-title">
            {t("devices.online")} {online.length}
          </div>
          <div className="card">
            {online.map((device) => (
              <button
                type="button"
                className="row-button"
                key={device.device_sid}
                onClick={() => onSelect(device)}
              >
                <div className="row">
                  <span className="device-icon">
                    💻<span className="online-dot" />
                  </span>
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span className="device-name">{device.meta?.name || t("devices.unnamed")}</span>
                    <br />
                    <span className="device-meta">
                      {device.meta?.platform ? `${device.meta.platform} · ` : ""}
                      {device.meta?.version ? `ZCode ${device.meta.version}` : "ZCode"}
                    </span>
                    <br />
                    <span className="device-meta">
                      {t("devices.fingerprint", {
                        fingerprint: relayV3DeviceFingerprint(device.public_key) ?? "—",
                      })}
                    </span>
                  </span>
                  <span aria-hidden>›</span>
                </div>
              </button>
            ))}
          </div>
        </>
      ) : null}
      {grouped.length > 0 ? (
        <>
          <div className="row-group-title">
            {t("devices.offline")} {grouped.length}
          </div>
          <div className="card">
            {grouped.map((device) => (
              <div className="row" key={device.device_sid} style={{ opacity: 0.6 }}>
                <span className="device-icon">💻</span>
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span className="device-name">{device.meta?.name || t("devices.unnamed")}</span>
                  <br />
                  <span className="device-meta">{t("devices.offline")}</span>
                </span>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function groupByMid(devices: RelayV3Device[]): RelayV3Device[] {
  const seen = new Set<string>();
  return devices.filter((device) => {
    if (seen.has(device.device_mid)) return false;
    seen.add(device.device_mid);
    return true;
  });
}
