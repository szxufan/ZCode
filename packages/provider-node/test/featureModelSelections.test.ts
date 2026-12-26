import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelConfigRules, ProviderConfigMap } from "@zcode/provider";
import {
  NodeModelSelectionConfigRepository,
  NodePersonalProviderConfigRepository,
  decodeProviderConfigFile,
  encodeProviderConfigFile,
} from "@zcode/provider-node";

// 功能绑定（spec：docs/specs/per-feature-model-binding.md）的存储层回归：
// codec 往返、FeatureId 白名单拒绝、Repository 读写/清除与无关更新不清绑定。

let tempDir: string;
let filePath: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "zcode-feature-models-"));
  filePath = join(tempDir, "provider_config.json");
});

afterEach(async () => {
  await removeDirWithRetry(tempDir);
});

// Windows 上文件锁释放有延迟；rm 失败重试而不是让 afterEach 抛错掩盖断言结果。
async function removeDirWithRetry(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await import("node:fs/promises").then((fs) => fs.rm(dir, { recursive: true, force: true }));
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

function emptyUpdate() {
  return {
    providers: ProviderConfigMap.empty(),
    models: ModelConfigRules.empty(),
    providerOrder: [] as const,
  };
}

const GIT_BINDING = {
  providerId: "provider-a",
  modelId: "model-1",
  options: { reasoningLevel: "high" },
} as const;

describe("featureModelSelections codec", () => {
  it("编码-解码往返保留绑定", () => {
    const encoded = encodeProviderConfigFile({
      ...emptyUpdate(),
      featureModelSelections: { "git-commit-message": GIT_BINDING },
    });
    const decoded = decodeProviderConfigFile(JSON.parse(JSON.stringify(encoded)));
    expect(decoded.featureModelSelections).toEqual({
      "git-commit-message": GIT_BINDING,
    });
  });

  it("未声明绑定时解码结果不带字段", () => {
    const decoded = decodeProviderConfigFile(
      JSON.parse(JSON.stringify(encodeProviderConfigFile(emptyUpdate()))),
    );
    expect(decoded.featureModelSelections).toBeUndefined();
  });

  it("未知功能键在解码边界被拒绝", () => {
    const encoded = encodeProviderConfigFile({
      ...emptyUpdate(),
      // 先按宽松对象落盘（绕过类型），模拟手写/旧工具写出的非法文件。
      featureModelSelections: { "unknown-feature": GIT_BINDING },
    } as ReturnType<typeof encodeProviderConfigFile>) as Record<string, unknown>;
    const config = encoded.config as Record<string, unknown>;
    config.featureModelSelections = { "unknown-feature": GIT_BINDING };
    expect(() => decodeProviderConfigFile(encoded)).toThrow();
  });

  it("v1 文件（含 defaultModelSelection）迁移为 v2：默认丢弃、Provider 事实保留", () => {
    const v1File = {
      schemaVersion: 1,
      config: {
        providerOrder: ["provider-a"],
        providerConfigRules: { providerRules: [] },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
        defaultModelSelection: { providerId: "provider-a", modelId: "model-1" },
      },
    };
    const decoded = decodeProviderConfigFile(JSON.parse(JSON.stringify(v1File)));
    // 全局默认已移除（spec：per-feature-model-binding）：迁移只丢默认字段，
    // Provider/Model/排序原样保留，不能因 strict 解码失败让整份配置观感丢失。
    expect((decoded as { defaultModelSelection?: unknown }).defaultModelSelection).toBeUndefined();
    expect(decoded.providerOrder).toEqual(["provider-a"]);
    const reencoded = encodeProviderConfigFile(decoded) as { schemaVersion: number };
    expect(reencoded.schemaVersion).toBe(2);
  });
});

describe("NodeModelSelectionConfigRepository feature bindings", () => {
  it("saveFeatureSelection 写入并 readFeatureSelections 读回；null 清除后文件不落空表", async () => {
    const personal = new NodePersonalProviderConfigRepository({ filePath });
    const repository = new NodeModelSelectionConfigRepository({ personalRepository: personal });

    expect(await repository.readFeatureSelections()).toEqual({});

    await repository.saveFeatureSelection("git-commit-message", GIT_BINDING);
    await repository.saveFeatureSelection("agent-prompt-draft", {
      providerId: "provider-b",
      modelId: "model-2",
    });

    expect(await repository.readFeatureSelections()).toEqual({
      "git-commit-message": GIT_BINDING,
      "agent-prompt-draft": { providerId: "provider-b", modelId: "model-2" },
    });

    await repository.saveFeatureSelection("git-commit-message", null);
    expect(await repository.readFeatureSelections()).toEqual({
      "agent-prompt-draft": { providerId: "provider-b", modelId: "model-2" },
    });

    const raw = JSON.parse(await readFile(filePath, "utf-8")) as {
      config: { featureModelSelections?: Record<string, unknown> };
    };
    expect(raw.config.featureModelSelections).toEqual({
      "agent-prompt-draft": { providerId: "provider-b", modelId: "model-2" },
    });

    await repository.saveFeatureSelection("agent-prompt-draft", null);
    const cleared = JSON.parse(await readFile(filePath, "utf-8")) as {
      config: { featureModelSelections?: Record<string, unknown> };
    };
    expect(cleared.config.featureModelSelections).toBeUndefined();
  });

  it("无关的 Personal 更新不清掉已保存的功能绑定", async () => {
    await writeFile(
      filePath,
      JSON.stringify(
        encodeProviderConfigFile({
          ...emptyUpdate(),
          featureModelSelections: { "git-commit-message": GIT_BINDING },
        }),
      ),
      "utf-8",
    );
    const personal = new NodePersonalProviderConfigRepository({ filePath });
    await personal.update((current) => ({ ...current, providerOrder: ["provider-a"] }));
    const snapshot = await personal.read();
    expect(snapshot.featureModelSelections).toEqual({
      "git-commit-message": GIT_BINDING,
    });
    expect(snapshot.providerOrder).toEqual(["provider-a"]);
  });
});
