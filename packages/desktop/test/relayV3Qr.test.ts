import { describe, expect, it } from "vitest";

import { resolveRelayV3QrBaseUrl } from "../src/main/remote-relay-v3/relayV3Qr.js";

// 二维码 base 是状态投影的一部分；配置错误必须安全降级，不能影响其他状态展示。

describe("Relay V3 QR base URL", () => {
  it("默认追加手机页面路径和尾斜杠", () => {
    expect(resolveRelayV3QrBaseUrl("https://relay.test", null)).toBe(
      "https://relay.test/remote/v4/",
    );
    expect(resolveRelayV3QrBaseUrl("https://relay.test/", null)).toBe(
      "https://relay.test/remote/v4/",
    );
  });

  it("自定义静态页保留路径并补尾斜杠", () => {
    expect(resolveRelayV3QrBaseUrl("https://relay.test", "https://pages.test/remote/v4")).toBe(
      "https://pages.test/remote/v4/",
    );
  });

  it("无效自定义配置安全降级", () => {
    expect(resolveRelayV3QrBaseUrl("https://relay.test", "not-a-url")).toBeNull();
  });
});
