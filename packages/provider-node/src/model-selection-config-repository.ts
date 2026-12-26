import type {
  FeatureModelSelections,
  PersonalProviderConfigRepository,
} from "@zcode/provider";
import type { ModelSelection } from "@zcode/provider";
import type { ModelFeatureId } from "@zcode/shared/model-selection";

export interface NodeModelSelectionConfigRepositoryOptions {
  readonly personalRepository: PersonalProviderConfigRepository;
}

/** 功能绑定只是 Personal 文件的字段；IO、锁和失效通知由同一个 Repository 拥有。 */
export class NodeModelSelectionConfigRepository {
  readonly #personal: PersonalProviderConfigRepository;
  readonly #subscriptions = new Set<() => void>();
  #disposed = false;

  constructor(options: NodeModelSelectionConfigRepositoryOptions) {
    this.#personal = options.personalRepository;
  }

  /** 按功能读取绑定（规格：docs/specs/per-feature-model-binding.md）；未绑定时返回空表。 */
  async readFeatureSelections(): Promise<FeatureModelSelections> {
    this.#assertNotDisposed();
    return (await this.#personal.read()).featureModelSelections ?? {};
  }

  /**
   * 写入/清除单个功能的绑定；null 删除该键（编码边界省略空表，文件不落空对象）。
   * 与 Provider/Model 更新共用同一把文件锁，写入互斥由 Personal Repository 保证。
   */
  async saveFeatureSelection(
    featureId: ModelFeatureId,
    selection: ModelSelection | null,
  ): Promise<void> {
    this.#assertNotDisposed();
    await this.#personal.update((current) => {
      const next: Record<string, ModelSelection> = { ...(current.featureModelSelections ?? {}) };
      if (selection === null) delete next[featureId];
      else next[featureId] = selection;
      const hasBindings = Object.keys(next).length > 0;
      return {
        ...current,
        ...(hasBindings ? { featureModelSelections: next } : { featureModelSelections: undefined }),
      };
    });
  }

  onDidChange(listener: (reason: string) => void): () => void {
    this.#assertNotDisposed();
    const unsubscribe = this.#personal.onDidChange(listener);
    const dispose = () => {
      this.#subscriptions.delete(dispose);
      unsubscribe();
    };
    this.#subscriptions.add(dispose);
    return dispose;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const dispose of this.#subscriptions) dispose();
    // 不销毁共享 Personal Repository；它仍由 Config Runtime 生命周期管理。
  }

  #assertNotDisposed(): void {
    if (this.#disposed) throw new Error("NodeModelSelectionConfigRepository 已 dispose");
  }
}
