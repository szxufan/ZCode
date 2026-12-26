import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { SharedZCodeCredentialStore } from "@zcode/adapters/auth";
import { createSharedZCodeCredentialStore } from "@zcode/adapters/auth";
import { NodePersonalProviderConfigRepository } from "@zcode/provider-node";
import { ProviderConfig } from "@zcode/provider";
import { configureCodingPlanApiKey } from "../src/auth-login.js";
import { startProcessProviderRegistryRuntime } from "../src/app/process-provider-registry-runtime.js";
import { importLegacyCliPersonalProviderConfig } from "../src/app/legacy-cli-personal-provider-config-importer.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true, maxRetries: 5 })),
  );
});

// 全局默认模型已移除（docs/specs/per-feature-model-binding.md）：登录与旧配置导入
// 都不再产出 defaultModelSelection，本组用例守住「不写默认、Provider 事实照常迁移」的边界。
describe("CLI Personal 文件默认选择边界", () => {
  it("登录沿用注入的 Personal 路径，只保存凭据不写默认选择", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cli-login-no-default-"));
    directories.push(directory);
    const personalPath = join(directory, "injected-personal.json");
    const env = {
      ZCODE_CREDENTIAL_SECRET: "fixture-only",
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: personalPath,
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: fileURLToPath(
        new URL("../../../../../config/provider/zcode-builtin.json", import.meta.url),
      ),
    };
    const repository = new NodePersonalProviderConfigRepository({
      filePath: personalPath,
      pollingIntervalMs: false,
    });
    try {
      await repository.update((current) => ({
        ...current,
        providers: current.providers.setRule({
          providerId: "custom",
          providerName: "Keep Me",
          config: new ProviderConfig({ personalModelIds: ["model-a"] }),
        }),
      }));
      const credentialStore = createSharedZCodeCredentialStore({
        baseDir: join(directory, "credentials"),
        env,
      });
      const result = await configureCodingPlanApiKey({
        apiKey: "fixture-key",
        providerId: "bigmodel",
        credentialStore,
        env,
      });
      expect(result.configPath).toBe(personalPath);
      const stored = await repository.read();
      expect(stored.defaultModelSelection).toBeUndefined();
      expect(stored.providers.getRule("custom")?.providerName).toBe("Keep Me");
      expect(stored.providers.getRule("custom")?.config.personalModelIds).toEqual(["model-a"]);
    } finally {
      repository.dispose();
    }
  });
  it("旧输入一次性产出 Provider 外层身份与模型配置，不再迁移默认选择", () => {
    const input = {
      model: "custom/model-a",
      provider: {
        custom: {
          name: "My Provider",
          kind: "openai-compatible",
          options: { apiKey: "fixture-key", baseURL: "https://fixture.test/v1" },
          models: { "model-a": { limit: { context: 64_000 } } },
        },
      },
    };
    const before = JSON.stringify(input);
    const imported = importLegacyCliPersonalProviderConfig({ input });
    expect(imported.defaultModelSelection).toBeUndefined();
    expect(imported.providers.getRule("custom")?.providerName).toBe("My Provider");
    expect(imported.models.toPersonalJSON().providerModelRules[0]?.modelId).toBe("model-a");
    expect(JSON.stringify(input)).toBe(before);
  });

  it("Standalone 首次导入与 Protocol 重启只迁移 Provider 事实，不产默认选择", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cli-personal-no-default-"));
    directories.push(directory);
    const personalPath = join(directory, "provider_config.json");
    const legacyPath = join(directory, "legacy.json");
    const oldInput = JSON.stringify({ model: "fixture/model-a" });
    await writeFile(legacyPath, oldInput);
    const env = {
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: fileURLToPath(
        new URL("../../../../../config/provider/zcode-builtin.json", import.meta.url),
      ),
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: personalPath,
    };
    // 不读取测试机账号凭据，只有迁移和正式文件读写参与本用例。
    const credentialStore = { loadMany: async () => ({}) } as unknown as SharedZCodeCredentialStore;
    const standalone = await startProcessProviderRegistryRuntime(env, {
      standalone: { legacyCliUserConfigFilePath: legacyPath, credentialStore },
    });
    try {
      expect(standalone.configuredDefaultModelSelection).toBeUndefined();
      // 旧输入只有裸 model 条目、无 Provider 块：导入不再产出默认选择，
      // 文件也不因「导入结果为空 Provider 集」而被创建（导入值为空 update）。
      const stored = JSON.parse(await readFile(personalPath, "utf8"));
      expect(stored.config.defaultModelSelection).toBeUndefined();
    } finally {
      standalone.dispose();
    }
    const protocol = await startProcessProviderRegistryRuntime(env);
    try {
      expect(protocol.configuredDefaultModelSelection).toBeUndefined();
      expect(
        (await protocol.runtime.personalRepository.read()).defaultModelSelection,
      ).toBeUndefined();
    } finally {
      protocol.dispose();
    }
    const restart = await startProcessProviderRegistryRuntime(env, {
      standalone: { legacyCliUserConfigFilePath: legacyPath, credentialStore },
    });
    try {
      expect(restart.configuredDefaultModelSelection).toBeUndefined();
      expect(await readFile(legacyPath, "utf8")).toBe(oldInput);
    } finally {
      restart.dispose();
    }
  });
});
