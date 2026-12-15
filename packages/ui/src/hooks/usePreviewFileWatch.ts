import { useEffect, useState } from "react";
import type { IDisposable } from "@zcode/rpc";
import type { IFileWatcherService } from "@zcode/services";
import type { FileWatchEvent } from "@zcode/shared";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import { logger } from "@/logger.js";
import { getContainingDirectoryPath } from "@/lib/path.js";

interface PreviewFileWatchSnapshot {
  filePath: string | null;
  fileWatcherService: IFileWatcherService | null;
  ready: boolean;
  reloadGeneration: number;
}

interface PreviewFileWatchResult {
  ready: boolean;
  reloadGeneration: number;
}

/** 不监听时的返回值：读取方不必等待 watcher，直接读。 */
const NOT_WATCHING: PreviewFileWatchResult = { ready: true, reloadGeneration: 0 };

function normalizeFileWatchPathForCompare(path: string): string {
  const normalized = path.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  return /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}

/**
 * 目录事件是否命中目标文件。`changedPath` 缺失（旧 Host、平台未返回文件名、
 * 同一防抖窗口含多个路径）时保守重读。
 */
export function shouldReloadPreviewForWatchEvent(event: FileWatchEvent, filePath: string): boolean {
  if (!event.changedPath) {
    return true;
  }
  return (
    normalizeFileWatchPathForCompare(event.changedPath) ===
    normalizeFileWatchPathForCompare(filePath)
  );
}

/**
 * 监听已打开文件所在目录，文件变更时递增 `reloadGeneration`，由 PreviewPane 的读取 effect
 * 据此重读（docs/ui/preview-pane.md「文件变更自动刷新」）。
 *
 * - `ready` 在 watcher 注册完成后才为 true；读取方先监听后读，避免订阅建立前的保存事件被漏掉。
 * - 监听父目录而不是文件句柄，兼容「临时文件 + 原子 rename」的保存方式。
 * - `source` 只用引用身份：重新点击同一路径会替换 source 对象，借此重新注册 watcher
 *   （监听目录被替换后 Host 会关闭 watcher，且没有关闭通知）。
 */
export function usePreviewFileWatch({
  filePath,
  source,
  fileWatcherService,
}: {
  filePath: string | null;
  source: CodeViewerSource | null;
  fileWatcherService: IFileWatcherService;
}): PreviewFileWatchResult {
  const [snapshot, setSnapshot] = useState<PreviewFileWatchSnapshot>({
    filePath: null,
    fileWatcherService: null,
    ready: false,
    reloadGeneration: 0,
  });

  useEffect(() => {
    let cancelled = false;
    let watcherId: string | null = null;
    let subscription: IDisposable | null = null;

    // 同一文件只换了 source 引用（重新点击同一路径）时保留 ready 与 reloadGeneration：
    // watcher 在下面重新注册，但读取方不会把这次重新注册当成一次磁盘变更。
    setSnapshot((current) =>
      current.filePath === filePath && current.fileWatcherService === fileWatcherService
        ? current
        : { filePath, fileWatcherService, ready: false, reloadGeneration: 0 },
    );
    if (!filePath) {
      return () => {
        cancelled = true;
      };
    }

    const directoryPath = getContainingDirectoryPath(filePath);
    if (!directoryPath) {
      setSnapshot({
        filePath,
        fileWatcherService,
        ready: true,
        reloadGeneration: 0,
      });
      return () => {
        cancelled = true;
      };
    }

    void fileWatcherService
      .watch({ path: directoryPath })
      .then(({ id }) => {
        if (cancelled) {
          void fileWatcherService.unwatch({ id });
          return;
        }
        watcherId = id;
        subscription = fileWatcherService.onDynamicChange(id)((event) => {
          if (!shouldReloadPreviewForWatchEvent(event, filePath)) {
            return;
          }
          logger.debug("[PreviewFileWatch] 源文件发生变化，刷新已打开预览", {
            path: filePath,
            changedPath: event.changedPath,
          });
          setSnapshot((current) =>
            current.filePath === filePath && current.fileWatcherService === fileWatcherService
              ? {
                  ...current,
                  ready: true,
                  reloadGeneration: current.reloadGeneration + 1,
                }
              : current,
          );
        });
        setSnapshot((current) =>
          current.filePath === filePath && current.fileWatcherService === fileWatcherService
            ? { ...current, ready: true }
            : current,
        );
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        // 文件监听只负责自动刷新；注册失败时仍允许首次读取和手动重新打开文件。
        logger.warn("[PreviewFileWatch] 监听文件所在目录失败", {
          path: filePath,
          directoryPath,
          error: error instanceof Error ? error.message : String(error),
        });
        setSnapshot((current) =>
          current.filePath === filePath && current.fileWatcherService === fileWatcherService
            ? { ...current, ready: true }
            : current,
        );
      });

    return () => {
      cancelled = true;
      subscription?.dispose();
      if (watcherId) {
        void fileWatcherService.unwatch({ id: watcherId }).catch((error: unknown) => {
          logger.warn("[PreviewFileWatch] 停止监听文件所在目录失败", {
            path: filePath,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    };
  }, [filePath, source, fileWatcherService]);

  // 远程重连或 Host 替换会在 source path 不变时切换 workspace service。
  // ready 必须属于当前 watcher service，不能在 effect 清理前复用旧 service 的订阅状态。
  if (!filePath) {
    return NOT_WATCHING;
  }
  return snapshot.filePath === filePath && snapshot.fileWatcherService === fileWatcherService
    ? { ready: snapshot.ready, reloadGeneration: snapshot.reloadGeneration }
    : { ready: false, reloadGeneration: 0 };
}
