import type { AppSettings } from "@zcode/shared";

// Relay V3 本机设置 owner：所有 relayV3 子对象更新在同一队列内 read-modify-write，
// 避免 UI 陈旧快照或并发命令整块覆盖 endpoint / lastEnabled / pairing 策略。

interface RelayV3SettingsIO {
  read(): Promise<AppSettings | null>;
  patch(patch: Partial<AppSettings>): Promise<void>;
}

export class RelayV3SettingsStore {
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(private readonly io: RelayV3SettingsIO) {}

  read(): Promise<AppSettings | null> {
    return this.io.read();
  }

  current(): Promise<NonNullable<AppSettings["relayV3"]>> {
    return this.io.read().then((settings) => settings?.relayV3 ?? {});
  }

  setRequirePairingProof(required: boolean): Promise<{ ok: true }> {
    return this.mutate(async () => {
      const current = await this.current();
      await this.io.patch({ relayV3: { ...current, requirePairingProof: required } });
      return { ok: true as const };
    });
  }

  /** 欢迎页登录门禁跳过标志；一经设置登出/切地址都不重置（docs/ui/relay-login.md §2）。 */
  setLoginGateDismissed(): Promise<{ ok: true }> {
    return this.mutate(async () => {
      const current = await this.current();
      if (current.loginGateDismissed === true) return { ok: true as const };
      await this.io.patch({ relayV3: { ...current, loginGateDismissed: true } });
      return { ok: true as const };
    });
  }

  setLastEnabled(target: { workspacePath: string; workspaceIdentity?: string }): Promise<void> {
    return this.mutate(async () => {
      const current = await this.current();
      await this.io.patch({ relayV3: { ...current, lastEnabled: target } });
    });
  }

  clearLastEnabled(): Promise<void> {
    return this.mutate(async () => {
      const { lastEnabled: _cleared, ...rest } = await this.current();
      await this.io.patch({ relayV3: rest });
    });
  }

  setEndpointOrigin(endpointOrigin: string): Promise<void> {
    return this.mutate(async () => {
      const current = await this.current();
      await this.io.patch({ relayV3: { ...current, endpointOrigin } });
    });
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation);
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
