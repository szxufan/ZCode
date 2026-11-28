import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestRelay, type TestRelay } from "./helpers.js";

// §5.4：手机页面必须能从二维码给出的 /remote/v4/ 路径打开，且相对资源也要可达。

describe("Relay 手机页面静态路由", () => {
  let relay: TestRelay;
  let staticDir: string;

  beforeAll(async () => {
    staticDir = mkdtempSync(join(tmpdir(), "relay-static-"));
    writeFileSync(join(staticDir, "index.html"), "<html><body>remote-v4</body></html>");
    mkdirSync(join(staticDir, "assets"));
    writeFileSync(join(staticDir, "assets", "app.js"), "window.remoteV4 = true;");
    relay = await startTestRelay({ staticDir });
  });

  afterAll(async () => {
    await relay.close();
    rmSync(staticDir, { recursive: true, force: true });
  });

  it("/remote/v4/ 返回页面入口，相对资源也能加载", async () => {
    const page = await fetch(`${relay.httpUrl}/remote/v4/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("remote-v4");

    const asset = await fetch(`${relay.httpUrl}/remote/v4/assets/app.js`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain("window.remoteV4");
  });

  it("根目录仍保留兼容入口", async () => {
    const page = await fetch(`${relay.httpUrl}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("remote-v4");
  });
});
