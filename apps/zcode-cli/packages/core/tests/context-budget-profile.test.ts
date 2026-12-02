import { describe, expect, it } from "vitest";

import {
  applyContextBudgetToToolResultBudget,
  getAutoCompactBufferTokens,
  getAutoCompactOutputReserveTokens,
  getAutoCompactThreshold,
  resolveContextBudgetProfile,
} from "../src/compact/policy.js";

describe("context budget profile", () => {
  it("keeps 128K and larger windows on the existing numbers", () => {
    expect(
      getAutoCompactOutputReserveTokens({ contextWindow: 128_000, maxOutputTokens: 64_000 }),
    ).toBe(21_000);
    expect(getAutoCompactBufferTokens({ contextWindow: 128_000 })).toBe(13_000);
    expect(getAutoCompactThreshold({ contextWindow: 128_000, maxOutputTokens: 64_000 })).toBe(
      94_000,
    );

    expect(
      getAutoCompactOutputReserveTokens({ contextWindow: 200_000, maxOutputTokens: 32_000 }),
    ).toBe(21_000);
    expect(getAutoCompactThreshold({ contextWindow: 200_000, maxOutputTokens: 32_000 })).toBe(
      166_000,
    );

    expect(
      getAutoCompactOutputReserveTokens({ contextWindow: 1_000_000, maxOutputTokens: 128_000 }),
    ).toBe(80_000);
    expect(getAutoCompactThreshold({ contextWindow: 1_000_000, maxOutputTokens: 128_000 })).toBe(
      907_000,
    );
  });

  it("does not degenerate to a zero threshold on 32K windows", () => {
    expect(
      getAutoCompactOutputReserveTokens({ contextWindow: 32_000, maxOutputTokens: 16_000 }),
    ).toBe(11_200);
    expect(getAutoCompactBufferTokens({ contextWindow: 32_000 })).toBe(3_200);
    expect(getAutoCompactThreshold({ contextWindow: 32_000, maxOutputTokens: 16_000 })).toBe(
      17_600,
    );

    expect(
      getAutoCompactOutputReserveTokens({ contextWindow: 32_000, maxOutputTokens: 8_000 }),
    ).toBe(8_000);
    expect(getAutoCompactThreshold({ contextWindow: 32_000, maxOutputTokens: 8_000 })).toBe(
      20_800,
    );
  });

  it("scales the buffer by window below 128K", () => {
    expect(getAutoCompactBufferTokens({ contextWindow: 64_000 })).toBe(6_400);
    expect(getAutoCompactThreshold({ contextWindow: 64_000, maxOutputTokens: 32_000 })).toBe(
      36_600,
    );
  });

  it("derives aggressive knobs for <64K windows", () => {
    const profile = resolveContextBudgetProfile({
      contextWindow: 32_000,
      maxOutputTokens: 16_000,
    });

    expect(profile).toMatchObject({
      mode: "slim",
      intensity: "aggressive",
      outputReserveTokens: 11_200,
      bufferTokens: 3_200,
      autoCompactThreshold: 17_600,
      toolResultMaxBytes: 8_192,
      readDefaultMaxLines: 256,
      skillsMetadataBudget: 4_000,
      microcompact: { enabled: true, keepRecentToolResults: 2 },
      postCompactFileRestore: { maxFiles: 2, maxFileTokens: 2_000, maxTotalTokens: 8_000 },
      promptTrim: {
        dropDesktopContext: true,
        dropFinishingWork: true,
        dropMemoryNotes: true,
      },
      autoDeferTools: true,
    });
  });

  it("derives balanced knobs for 64K–128K windows", () => {
    const profile = resolveContextBudgetProfile({
      contextWindow: 64_000,
      maxOutputTokens: 32_000,
      configuredSkillMetadataBudget: 20_000,
    });

    expect(profile).toMatchObject({
      mode: "slim",
      intensity: "balanced",
      autoCompactThreshold: 36_600,
      toolResultMaxBytes: 10_980,
      readDefaultMaxLines: 343,
      skillsMetadataBudget: 8_000,
      microcompact: { enabled: true, keepRecentToolResults: 3 },
      postCompactFileRestore: { maxFiles: 3, maxFileTokens: 3_000, maxTotalTokens: 20_000 },
      promptTrim: {
        dropDesktopContext: true,
        dropFinishingWork: false,
        dropMemoryNotes: false,
      },
      autoDeferTools: true,
    });
  });

  it("derives light knobs for 128K–250K windows", () => {
    const profile = resolveContextBudgetProfile({
      contextWindow: 200_000,
      maxOutputTokens: 32_000,
    });

    expect(profile).toMatchObject({
      mode: "slim",
      intensity: "light",
      autoCompactThreshold: 166_000,
      toolResultMaxBytes: 49_800,
      readDefaultMaxLines: 1_556,
      skillsMetadataBudget: 12_000,
      postCompactFileRestore: { maxFiles: 5, maxFileTokens: 5_000, maxTotalTokens: 50_000 },
      promptTrim: {
        dropDesktopContext: false,
        dropFinishingWork: false,
        dropMemoryNotes: false,
      },
      autoDeferTools: true,
    });
    expect(profile.microcompact).toBeUndefined();
  });

  it("keeps 250K and unknown windows standard", () => {
    for (const contextWindow of [250_000, 1_000_000, undefined]) {
      const profile = resolveContextBudgetProfile({
        contextWindow,
        maxOutputTokens: 128_000,
        configuredSkillMetadataBudget: 15_000,
      });

      expect(profile).toMatchObject({
        mode: "standard",
        toolResultMaxBytes: 100_000,
        readDefaultMaxLines: 2_000,
        skillsMetadataBudget: 15_000,
        autoDeferTools: false,
      });
      expect(profile.intensity).toBeUndefined();
      expect(profile.microcompact).toBeUndefined();
      expect(profile.promptTrim).toEqual({
        dropDesktopContext: false,
        dropFinishingWork: false,
        dropMemoryNotes: false,
      });
    }
  });

  it("caps the configured skills budget instead of replacing it", () => {
    expect(
      resolveContextBudgetProfile({
        contextWindow: 64_000,
        configuredSkillMetadataBudget: 5_000,
      }).skillsMetadataBudget,
    ).toBe(5_000);
    expect(
      resolveContextBudgetProfile({
        contextWindow: 32_000,
        configuredSkillMetadataBudget: 5_000,
      }).skillsMetadataBudget,
    ).toBe(4_000);
    expect(
      resolveContextBudgetProfile({
        contextWindow: 200_000,
        configuredSkillMetadataBudget: 40_000,
      }).skillsMetadataBudget,
    ).toBe(12_000);
  });

  it("keeps the tool result budget monotonic with the compact threshold", () => {
    const budgets = [32_000, 64_000, 128_000, 200_000].map(
      (contextWindow) =>
        resolveContextBudgetProfile({ contextWindow, maxOutputTokens: 32_000 }).toolResultMaxBytes,
    );

    expect(budgets).toEqual([...budgets].sort((left, right) => left - right));
    expect(new Set(budgets).size).toBe(budgets.length);
  });

  it("clamps tool result budgets only for slim models", () => {
    const budget = { maxInlineBytes: 100_000, maxModelBytes: 100_000, strategy: "truncate" as const };

    expect(
      applyContextBudgetToToolResultBudget(budget, {
        contextWindow: 64_000,
        maxOutputTokens: 32_000,
      }),
    ).toMatchObject({ maxInlineBytes: 10_980, maxModelBytes: 10_980 });

    expect(
      applyContextBudgetToToolResultBudget(budget, {
        contextWindow: 1_000_000,
        maxOutputTokens: 128_000,
      }),
    ).toBe(budget);

    expect(
      applyContextBudgetToToolResultBudget(budget, {
        contextWindow: 64_000,
        maxOutputTokens: 32_000,
        exempt: true,
      }),
    ).toBe(budget);
  });

  it("never raises a tool's own smaller result budget", () => {
    const budget = { maxInlineBytes: 4_096, maxModelBytes: 4_096, strategy: "truncate" as const };

    expect(
      applyContextBudgetToToolResultBudget(budget, {
        contextWindow: 32_000,
        maxOutputTokens: 16_000,
      }),
    ).toMatchObject({ maxInlineBytes: 4_096, maxModelBytes: 4_096 });
  });
});
