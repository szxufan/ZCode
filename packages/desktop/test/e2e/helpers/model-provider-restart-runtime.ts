import { ZCODE_AGENT_PROVIDER } from "@zcode/shared";
import { getE2EAppDataPaths, waitForWorkspaceApp } from "./desktop-app.js";
import { reloadElectronSessionSafely } from "./e2e-electron-reload.js";
import { flushElectronStorageData } from "./e2e-electron-storage.js";
import { skipOccupationOnboardingIfPresent } from "./occupation-onboarding.js";

const paths = getE2EAppDataPaths();
const MODEL_SELECTION_RECENT_KEY_PREFIX = "zcode-composer-recent:v2:";
let retainedRestartUserDataDir: string | null = null;

export interface ModelProviderRestartOptions {
  afterElectronProcessExit?: () => Promise<void> | void;
}

export async function seedTurboAgentStartupModel(providerId: string, modelId: string) {
  // 全局默认模型已移除（spec：per-feature-model-binding）：启动模型写入当前项目的
  // Composer Recent，由新任务草稿初始化读取；不再写 provider_config.json。
  await browser.execute(
    (workspacePath, selection, appProvider) => {
      const state = (
        window as Window & {
          __zcodeSessionStoreE2E?: {
            getState(): { workspaces: Record<string, { draftProjectId?: string | null }> };
          };
        }
      ).__zcodeSessionStoreE2E?.getState().workspaces[workspacePath];
      if (!state) throw new Error(`当前工作区草稿状态未就绪: ${workspacePath}`);
      const recentKey = `zcode-composer-recent:v2:${JSON.stringify([
        "desktop",
        "local",
        state.draftProjectId ?? null,
      ])}`;
      const parseRecord = (raw: string | null): Record<string, unknown> | null => {
        if (!raw) return null;
        try {
          const value: unknown = JSON.parse(raw);
          return value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : null;
        } catch {
          return null;
        }
      };
      const previous = parseRecord(window.localStorage.getItem(recentKey)) ?? {};
      // 旧的 workspace 级 Recent（ensureUpstreamProviderForE2E 仍会写）作为档位来源，
      // 保持「启动模型 + 默认思考档位」的旧 fixture 语义；身份不匹配时不借用。
      const legacy = parseRecord(
        window.localStorage.getItem(`zcode-model-selection-recent-v1:${workspacePath}`),
      );
      const legacySelection =
        legacy && typeof legacy.modelSelection === "object" && legacy.modelSelection !== null
          ? (legacy.modelSelection as Record<string, unknown>)
          : legacy;
      const legacyOptions =
        legacySelection?.providerId === selection.providerId &&
        legacySelection?.modelId === selection.modelId &&
        legacySelection.options &&
        typeof legacySelection.options === "object"
          ? legacySelection.options
          : undefined;
      window.localStorage.setItem(
        recentKey,
        JSON.stringify({
          ...previous,
          modelSelection: { ...selection, ...(legacyOptions ? { options: legacyOptions } : {}) },
        }),
      );
      window.localStorage.setItem("zcode-last-agent-provider", appProvider);
    },
    paths.workspace,
    { providerId, modelId },
    ZCODE_AGENT_PROVIDER,
  );
}

export async function restartIntoWorkspacePreservingProfile(
  workspacePath: string,
  options: ModelProviderRestartOptions = {},
) {
  const isFirstRestart = retainedRestartUserDataDir === null;
  if (isFirstRestart) {
    retainedRestartUserDataDir = (await browser.electron.execute((electron) =>
      electron.app.getPath("userData"),
    )) as string;
  }
  const requestedCapabilities = browser.requestedCapabilities as WebdriverIO.Capabilities & {
    "goog:chromeOptions"?: { args?: string[] };
  };
  const chromeOptions = requestedCapabilities["goog:chromeOptions"] ?? {};
  requestedCapabilities["goog:chromeOptions"] = {
    ...chromeOptions,
    args: [
      ...(chromeOptions.args ?? []).filter((arg) => !arg.startsWith("--user-data-dir=")),
      `--user-data-dir=${retainedRestartUserDataDir}`,
    ],
  };

  // Bug 根因：旧实现只在第一次重启 flush；第二、三次依赖固定 pause，进程退出可能
  // 早于 Chromium DOMStorage 异步落盘，下一 case 会恢复上一条 thoughtLevel。
  // reload helper 已在每次新 session 后重建并探测 Electron service bridge，因此每次
  // 退出都通过当前 bridge 建立真实持久化屏障，不能再用机器负载相关的 sleep 代替。
  await flushElectronStorageData(browser);
  await reloadElectronSessionSafely(browser, {
    afterElectronProcessExit: options.afterElectronProcessExit,
  });
  // 隔离账号首次登录会出现职业引导，须通过真实 UI 完成后才能等待工作区就绪。
  await skipOccupationOnboardingIfPresent();
  // Bug 根因：Puppeteer targetId 不保证同时是 ChromeDriver window handle，
  // 长批次直接 switchToWindow(targetId) 会破坏 CDP bridge。复用共享 helper 的
  // BrowserWindow URL + handle/target 交集切换，和 WDIO preflight 保持同一合同。
  // 虚拟项目启动只恢复活动目录，不能先等待无关的默认 workspace。
  await waitForWorkspaceApp(workspacePath, 60000);
}

export async function restartIntoWorkspaceRestoringPreferences(
  workspacePath: string,
  options: ModelProviderRestartOptions = {},
) {
  const persistedModelPreferences = await browser.execute(
    (modelSelectionRecentKeyPrefix) =>
      Object.fromEntries(
        Object.entries(window.localStorage).filter(
          ([key]) =>
            key.startsWith("zcode-last-agent-") ||
            // 旧 helper 遗漏项目 Recent 与导航映射，重启后播种值不再属于当前作用域。
            key.startsWith(modelSelectionRecentKeyPrefix) ||
            key.startsWith("zcode-composer-workspace-scope:v1:"),
        ),
      ),
    MODEL_SELECTION_RECENT_KEY_PREFIX,
  );
  // Bug 根因：SQLite/provider fixture 若在旧 Host/Agent 存活时写入，会被退出阶段的
  // 迟到持久化覆盖。只把调用方写操作放进 reload 的进程退出屏障，不用 pause 猜时序。
  await reloadElectronSessionSafely(browser, {
    afterElectronProcessExit: options.afterElectronProcessExit,
  });
  await waitForWorkspaceApp(workspacePath, 60000);
  await browser.execute((preferences) => {
    for (const [key, value] of Object.entries(preferences)) {
      window.localStorage.setItem(key, value);
    }
    window.location.reload();
  }, persistedModelPreferences);
  // 通用回退 case 需要在新 renderer 启动后恢复“待判定偏好”，不能把无效模型
  // 提前写成 Agent 启动模型。它们只验证偏好回退，不验证首个 deferred session。
  await waitForWorkspaceApp(workspacePath, 60000);
}
