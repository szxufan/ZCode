import { createPortal } from "react-dom";
import type { MarkdownSelectionTarget } from "@/lib/conversationSelectionReference.js";
/* eslint-disable max-lines -- PreviewPane 当前同时承载文件读取、图片与 Office 预览、markdown/code 渲染和顶部路径面包屑；后续需按 header/body 边界继续拆分。 */
import {
  Fragment,
  type CSSProperties,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronRightIcon, Ellipsis, EyeIcon, FileCode2Icon, PencilIcon } from "lucide-react";
import { nanoid } from "nanoid";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import type {
  FileBinaryPreview,
  FileMediaPreview,
  FileTextSlice,
  TextEditBlockReason,
} from "@zcode/shared";
import type { IFileService, IMediaPreviewService } from "@zcode/services";
import { TID_PREVIEW_PANE, TID_PREVIEW_PANE_PARTIAL_HINT } from "@zcode/shared/test-ids";
import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { usePreviewFileWatch } from "@/hooks/usePreviewFileWatch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { usePdfViewerLabels, usePptxViewerLabels } from "@/hooks/usePreviewViewerLabels.js";
import {
  FILE_VIEWER_MAX_TEXT_BYTES,
  createDiffSourceFilePreviewSource,
  inferImageMediaType,
  inferMediaPreview,
  isPdfPreviewPath,
  isPptxPreviewPath,
  type CodeViewerSource,
  type MediaCodeViewerSource,
} from "@/lib/codeViewer.js";
import type { PdfViewerSource } from "@/components/ui/pdf-viewer.js";
import { normalizeCodeViewerSource } from "@/lib/codeViewerSource.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "@/lib/fileDisplay.js";
import { getPathLeaf, isAbsoluteFilePath } from "@/lib/path.js";
import { decodeBase64ToArrayBuffer, getOfficeFilePreviewKind } from "@/lib/officeFilePreview.js";
import { OpenSplitButton } from "@/OpenSplitButton.js";
import { logger } from "@/logger.js";
import { useZCodeStore } from "@/store/StoreProvider.js";
import { useCodeCommentPreviewStore } from "@/store/codeCommentPreviewStore.js";
import { resolveTheme } from "@/useTheme.js";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { PreviewPaneContent, resolveFileLinkFocusedRanges } from "@/previewPaneContent.js";
import { PreviewPaneTextEditor, confirmAllUnsavedSessions } from "@/preview-pane/index.js";
import {
  dispatchCodeCommentAddToChat,
  dispatchCodeCommentRemoveFromChat,
  isCodeCommentMarkedRemoved,
  type CodeCommentPreview,
  type CodeCommentRange,
} from "@/lib/codeCommentContext.js";
import {
  getWorkspaceFileRelativePath,
  isWorkspaceFilePathInside,
} from "@/workspace-file-tree/model.js";
import type { WorkspaceFileDragPayload } from "@/lib/workspaceFileDrag.js";
import {
  assertPptxPreviewDataComplete,
  isPptxPreviewIncompleteFileError,
  readPptxPreviewData,
} from "@/lib/pptxPreviewData.js";

interface CodeViewerBreadcrumbData {
  rootLabel: string | null;
  parentSegments: string[];
  fileLabel: string;
  fileIconSrc: string | null;
}

type BreadcrumbMaskState = "none" | "left" | "right" | "both";

const BREADCRUMB_MASK_CLASS_BY_STATE: Record<BreadcrumbMaskState, string> = {
  none: "",
  left: "[mask-image:linear-gradient(to_right,transparent_0,black_16px,black_100%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0,black_16px,black_100%)]",
  right:
    "[mask-image:linear-gradient(to_right,black_0,black_calc(100%-16px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,black_0,black_calc(100%-16px),transparent_100%)]",
  both: "[mask-image:linear-gradient(to_right,transparent_0,black_16px,black_calc(100%-16px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0,black_16px,black_calc(100%-16px),transparent_100%)]",
};
const PREVIEW_PANE_DEFERRED_PLACEHOLDER_LINE_WIDTHS = [
  44, 72, 58, 86, 64, 78, 52, 90, 68, 48, 82, 60,
] as const;
const EMPTY_CODE_COMMENT_PREVIEWS: readonly CodeCommentPreview[] = [];

function normalizeBreadcrumbPathSegments(path: string): string[] {
  return path.replace(/\\/g, "/").split("/").filter(Boolean);
}

function isMarkdownSource(source: CodeViewerSource): boolean {
  return source.type === "text" && source.language === "markdown";
}

function isSvgSource(source: CodeViewerSource): boolean {
  return source.type === "text" && source.path?.toLowerCase().endsWith(".svg") === true;
}

function isMarkdownFilePath(path?: string): boolean {
  if (!path) {
    return false;
  }

  const normalizedPath = path.toLowerCase();
  return normalizedPath.endsWith(".md") || normalizedPath.endsWith(".markdown");
}

/** Host 返回的不可编辑原因 → 本地化文案；缺一个键会让禁用入口的 title 变成 undefined。 */
const EDIT_BLOCK_REASON_MESSAGE_ID: Record<TextEditBlockReason, string> = {
  binary: "codeViewer.edit.blocked.binary",
  "too-large": "codeViewer.edit.blocked.tooLarge",
  "not-lossless": "codeViewer.edit.blocked.notLossless",
  "mixed-line-endings": "codeViewer.edit.blocked.mixedLineEndings",
  "partial-read": "codeViewer.edit.blocked.partialRead",
  "host-unsupported": "codeViewer.edit.blocked.hostUnsupported",
};

export function isPreviewPaneMissingFileError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") {
      return true;
    }
  }

  const message = error instanceof Error ? error.message : String(error);
  return /\bENOENT\b/i.test(message) || /no such file or directory/i.test(message);
}

export function shouldToastPptxReferenceFileMissing(
  source: CodeViewerSource | null,
  error: unknown,
): boolean {
  return (
    source?.type === "pptx" &&
    source.referenceNavigation !== undefined &&
    isPreviewPaneMissingFileError(error)
  );
}

export function isPreviewPaneFileTooLargeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /file is too large to preview/i.test(message);
}

export function getPreviewPaneSafeErrorMessage(error: unknown, sourcePath: string): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!isAbsoluteFilePath(sourcePath)) {
    return message;
  }

  const sourceLeaf = getPathLeaf(sourcePath);
  const pathVariants = new Set([
    sourcePath,
    sourcePath.replace(/\\/g, "/"),
    sourcePath.replace(/\//g, "\\"),
  ]);

  let safeMessage = message;
  for (const pathVariant of pathVariants) {
    if (pathVariant !== sourceLeaf) {
      safeMessage = safeMessage.split(pathVariant).join(sourceLeaf);
    }
  }
  return safeMessage;
}

export function resolvePptxPreviewReadErrorMessage(
  error: unknown,
  options: {
    sourcePath: string;
    fileMissingMessage: string;
    legacyFileTooLargeMessage: string;
    incompleteFileMessage: string;
  },
): string {
  if (isPreviewPaneMissingFileError(error)) {
    return options.fileMissingMessage;
  }
  if (isPreviewPaneFileTooLargeError(error)) {
    return options.legacyFileTooLargeMessage;
  }
  if (isPptxPreviewIncompleteFileError(error)) {
    return options.incompleteFileMessage;
  }
  return getPreviewPaneSafeErrorMessage(error, options.sourcePath);
}

export function readPreviewPaneScrollMetrics(
  container: Pick<HTMLElement, "scrollHeight" | "scrollTop"> | null,
) {
  if (!container) {
    return null;
  }

  return {
    scrollHeight: container.scrollHeight,
    scrollTop: container.scrollTop,
  };
}

export function resolvePreviewPaneTextFileResult(result: FileTextSlice): {
  filePreview: FileTextSlice | null;
  fileTooLarge: boolean;
  /** 文件超过上限，只显示从 offset 0 开始的前部分完整行；顶栏据此提示。 */
  filePartial: boolean;
} {
  if (result.isBinary || !result.truncated) {
    return { filePreview: result, fileTooLarge: false, filePartial: false };
  }

  // 07-28 的 7a920f57c2 去掉过局部展示：当时把多个传输分块拼起来渲染，分块会切在 UTF-8
  // 字符中间产生乱码，且每块行号从 1 重置。现在只展示从 offset 0 开始的单段，并截到最后一个
  // '\n'（含）为止：行号自然从 1 连续；'\n' 是单字节 ASCII，不会落在多字节字符中间。
  // service 用 utf-8 解码，末尾被上限切开的多字节字符会变成 U+FFFD，但它一定在最后一个
  // 换行符之后，一并截掉。
  const lastNewline = result.content.lastIndexOf("\n");
  if (lastNewline < 0) {
    // 前部分没有换行符（单行巨型文件）：无法按完整行截断，沿用整页过大提示，不展示内容。
    return { filePreview: null, fileTooLarge: true, filePartial: false };
  }
  return {
    filePreview: { ...result, content: result.content.slice(0, lastNewline + 1) },
    fileTooLarge: false,
    filePartial: true,
  };
}

function isSvgFilePath(path?: string): boolean {
  return path?.toLowerCase().endsWith(".svg") ?? false;
}

function getFileImageMediaType(path?: string): string | null {
  const mediaType = inferImageMediaType(path);
  return mediaType && mediaType !== "image/svg+xml" ? mediaType : null;
}

// 面包屑内容区左右各 px-3（12px），文件名段保留宽度时一并算上。
const BREADCRUMB_FILE_LABEL_PADDING_PX = 24;

// 与 service 层 readFileRange 的默认分段大小对齐，一次 range 请求对应一次 RPC 调用。
const PDF_RANGE_CHUNK_BYTES = 256 * 1024;
// 小 PDF 直接循环拉全量（少量往返、渲染路径最简单）；超过阈值交给 pdf.js range 按需分段加载。
const PDF_FULL_READ_MAX_BYTES = 2 * 1024 * 1024;
export const PPTX_MAX_FILE_BYTES = 64 * 1024 * 1024;

export function isPptxPreviewFileTooLarge(size: number): boolean {
  return size > PPTX_MAX_FILE_BYTES;
}

function PreviewPaneDeferredHeavyContent({ style }: { style?: CSSProperties }) {
  return (
    <div
      aria-hidden="true"
      className="h-full w-full overflow-hidden bg-background"
      data-preview-pane-heavy-content-deferred="true"
      style={style}
    >
      {/* Bugfix: resize/sliver 阶段不能展示大文件 CodeViewer，但只放空白会明显闪烁。
          这里用少量静态 code-line 纹理保留预览区的视觉重量，不让千行 Shadow DOM 参与可见布局。 */}
      <div
        className="sticky top-0 flex h-full min-h-0 flex-col gap-1.5 overflow-hidden p-3"
        data-preview-pane-heavy-content-placeholder="true"
      >
        {PREVIEW_PANE_DEFERRED_PLACEHOLDER_LINE_WIDTHS.map((width, index) => (
          <div key={`${width}-${index}`} className="flex h-4 shrink-0 items-center gap-2">
            <span className="h-3 w-8 shrink-0 rounded-sm bg-surface" />
            <span className="h-3 rounded-sm bg-surface-hover" style={{ width: `${width}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function resolvePreviewPaneImageSource(
  source: CodeViewerSource | null,
): Extract<CodeViewerSource, { type: "image" }> | null {
  if (!source) {
    return null;
  }

  if (source.type === "image") {
    return source;
  }

  if (source.type !== "file") {
    return null;
  }

  const mediaType = getFileImageMediaType(source.path);
  if (!mediaType) {
    return null;
  }

  return {
    type: "image",
    title: source.title,
    path: source.path,
    mediaType,
  };
}

export function resolvePreviewPaneMediaSource(
  source: CodeViewerSource | null,
): MediaCodeViewerSource | null {
  if (!source) return null;
  if (source.type === "media") return source;
  if (source.type !== "file") return null;
  const media = inferMediaPreview(source.path);
  if (!media) return null;
  return { ...source, type: "media", ...media };
}

export function resolveMediaPlaybackErrorMessageId(
  code: number | undefined,
): "codeViewer.mediaUnsupported" | "codeViewer.mediaLoadFailed" {
  return code === 3 || code === 4 ? "codeViewer.mediaUnsupported" : "codeViewer.mediaLoadFailed";
}

export function resolvePreviewPanePdfSource(
  source: CodeViewerSource | null,
): Extract<CodeViewerSource, { type: "pdf" }> | null {
  if (!source) {
    return null;
  }

  if (source.type === "pdf") {
    return source;
  }

  if (source.type !== "file" || !isPdfPreviewPath(source.path)) {
    return null;
  }

  return {
    type: "pdf",
    title: source.title,
    path: source.path,
  };
}

export function resolvePreviewPanePptxSource(
  source: CodeViewerSource | null,
): Extract<CodeViewerSource, { type: "pptx" }> | null {
  if (!source) {
    return null;
  }

  if (source.type === "pptx") {
    return source;
  }

  if (source.type !== "file" || !isPptxPreviewPath(source.path)) {
    return null;
  }

  return {
    ...source,
    type: "pptx",
  };
}

export function shouldShowPreviewPaneHeaderDivider(source: CodeViewerSource | null): boolean {
  return Boolean(
    resolvePreviewPanePdfSource(source) ||
    resolvePreviewPanePptxSource(source) ||
    resolvePreviewPaneMediaSource(source) ||
    (source?.type === "file" && getOfficeFilePreviewKind(source.path)),
  );
}

function isPlainCodeSource(source: CodeViewerSource | null): boolean {
  if (!source) {
    return false;
  }

  if (source.type === "text") {
    return !isMarkdownSource(source) && !isSvgSource(source);
  }

  if (source.type === "file") {
    return (
      !isMarkdownFilePath(source.path) &&
      !isSvgFilePath(source.path) &&
      !getFileImageMediaType(source.path) &&
      // PDF、Office 和 PPTX 走专用只读预览，没有源码视图，也不该出现自动换行开关。
      !isPdfPreviewPath(source.path) &&
      !getOfficeFilePreviewKind(source.path) &&
      !isPptxPreviewPath(source.path)
    );
  }

  if (source.type === "media") return false;

  if (source.type === "code-review") {
    return true;
  }

  return false;
}

export function getPreviewPaneDisplayOptions(
  source: CodeViewerSource | null,
  viewModes: {
    markdownViewMode?: "preview" | "code";
    svgViewMode?: "preview" | "code";
  } = {},
) {
  const canToggleMarkdownView =
    source !== null &&
    (isMarkdownSource(source) || (source.type === "file" && isMarkdownFilePath(source.path)));
  const canToggleSvgView =
    source !== null &&
    (isSvgSource(source) || (source.type === "file" && isSvgFilePath(source.path)));
  const canToggleCodeWrap =
    isPlainCodeSource(source) ||
    (canToggleMarkdownView && viewModes.markdownViewMode === "code") ||
    (canToggleSvgView && viewModes.svgViewMode === "code");

  return {
    canToggleCodeWrap,
    canToggleMarkdownView,
    canToggleSvgView,
    hasMoreMenu: canToggleMarkdownView || canToggleSvgView || canToggleCodeWrap,
  };
}

function buildCodeViewerBreadcrumb(
  source: CodeViewerSource,
  workspacePath?: string,
): CodeViewerBreadcrumbData | null {
  const sourcePath = source.path;
  if (!sourcePath) {
    if (!source.title.trim()) {
      return null;
    }

    return {
      rootLabel: null,
      parentSegments: [],
      fileLabel: source.title,
      fileIconSrc: null,
    };
  }

  const normalizedSourcePath = sourcePath.replace(/\\/g, "/");
  const normalizedWorkspacePath = workspacePath?.replace(/\\/g, "/").replace(/\/+$/, "") ?? null;
  const sourceLeaf = getPathLeaf(sourcePath);
  const descriptor = resolveFileDisplayDescriptor(sourcePath);
  if (
    normalizedWorkspacePath &&
    (normalizedSourcePath === normalizedWorkspacePath ||
      normalizedSourcePath.startsWith(`${normalizedWorkspacePath}/`))
  ) {
    const relativePath =
      normalizedSourcePath === normalizedWorkspacePath
        ? ""
        : normalizedSourcePath.slice(normalizedWorkspacePath.length + 1);
    const relativeSegments = normalizeBreadcrumbPathSegments(relativePath);

    return {
      rootLabel: getPathLeaf(normalizedWorkspacePath),
      parentSegments: relativeSegments.slice(0, -1),
      fileLabel: relativeSegments.at(-1) ?? sourceLeaf,
      fileIconSrc: descriptor.fileIconSrc,
    };
  }

  const sourceSegments = normalizeBreadcrumbPathSegments(normalizedSourcePath);
  return {
    // 只有文件名的相对路径（如无本地路径的附件）没有根目录；过去把文件名同时当成根和文件，
    // 面包屑显示成「a.md > a.md」。
    rootLabel: sourcePath.startsWith("/")
      ? "/"
      : sourceSegments.length > 1
        ? (sourceSegments[0] ?? null)
        : null,
    parentSegments: sourcePath.startsWith("/")
      ? sourceSegments.slice(0, -1)
      : sourceSegments.slice(1, -1),
    fileLabel: sourceSegments.at(-1) ?? sourceLeaf,
    fileIconSrc: descriptor.fileIconSrc,
  };
}

export function resolvePreviewPaneImageFileReference(
  source: CodeViewerSource | null,
  workspacePath?: string,
  targetWorkspaceKey?: string,
): WorkspaceFileDragPayload | undefined {
  const sourceWorkspacePath = source?.workspacePath ?? workspacePath;
  const workspaceIdentity = source?.workspaceIdentity?.trim();
  if (!source?.path || !sourceWorkspacePath) return undefined;
  const sourceWorkspaceKey = workspaceIdentity || sourceWorkspacePath;
  const sourceIsRemote = Boolean(workspaceIdentity || source.workspaceRemoteSessionId);
  const targetIsRemote = Boolean(
    workspacePath && targetWorkspaceKey && targetWorkspaceKey !== workspacePath,
  );
  // 本地文件沿用文件树的跨工作区绝对引用；远端必须匹配身份，不能把另一 Host 的 path 交给当前草稿。
  if ((sourceIsRemote || targetIsRemote) && sourceWorkspaceKey !== targetWorkspaceKey)
    return undefined;
  return {
    type: "file",
    workspacePath: sourceWorkspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    path: source.path,
    // 预览允许工作区外路径；文件树的相对路径 helper 对外部文件只返回文件名，会误指向同名文件。
    relativePath: isWorkspaceFilePathInside(sourceWorkspacePath, source.path)
      ? getWorkspaceFileRelativePath(sourceWorkspacePath, source.path)
      : source.path,
    name: getPathLeaf(source.path) || source.title,
  };
}

/**
 * PreviewPane 的文件读取来源（docs/ui/preview-pane.md「读取来源」）。
 * 缺省为当前 workspace 的服务：工作区文件、远程工作区都走这里，行为不变。
 * 附件预览等不在 workspace 里的内容注入自己的实现；注入后按只读快照处理：
 * 不显示文件动作（打开方式、在文件夹中显示）、不能加代码评论、不监听文件变化。
 */
export interface PreviewPaneReadSource {
  fileService: Pick<
    IFileService,
    "stat" | "readTextFile" | "readFileRange" | "readMediaPreview" | "readBinaryPreview"
  >;
  mediaPreviewService: IMediaPreviewService | null;
}

/**
 * 需要监听磁盘变化的文件路径（docs/ui/preview-pane.md「文件变更自动刷新」）。
 * 只监听从磁盘读取的文件源；注入的读取来源是只读快照，code-review 固定的是评审时的内容，
 * 音视频重新准备播放地址会打断播放，内存内容不对应磁盘文件。
 */
export function resolvePreviewPaneWatchFilePath(
  source: CodeViewerSource | null,
  readSource: PreviewPaneReadSource | undefined,
): string | null {
  if (!source?.path || readSource) {
    return null;
  }
  switch (source.type) {
    case "file":
      return inferMediaPreview(source.path) ? null : source.path;
    case "pptx":
    case "pdf":
    case "image":
      return source.path;
    default:
      return null;
  }
}

// 文件变更后恢复滚动位置的重试帧数：代码行在 Shadow DOM 里异步渲染，与 CodeViewer
// 文件链接定位的重试上限一致。
const PREVIEW_PANE_SCROLL_RESTORE_MAX_FRAMES = 45;

export function PreviewPane({
  source: rawSource,
  workspacePath,
  onOpenBrowserUrl,
  onOpenCodeViewer,
  renderHeavyContent = true,
  headerContainer,
  markdownSelectionTarget,
  appliedFocusRequestId,
  onFocusRequestApplied,
  readSource,
  defaultMarkdownViewMode = "preview",
}: {
  source: CodeViewerSource | null;
  onClose: () => void;
  workspacePath?: string;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  renderHeavyContent?: boolean;
  /** 文件管理器将面包屑与目录开关放在同一工具栏，仍由预览维护文件操作。 */
  headerContainer?: HTMLElement | null;
  markdownSelectionTarget?: MarkdownSelectionTarget;
  /** 该预览 tab 已执行过的文件链接定位请求；与 source.focusRequestId 相同时不再滚动，只保留高亮。 */
  appliedFocusRequestId?: string;
  /** 文件链接定位成功后回报请求 id，由侧边面板状态记到 tab 上。 */
  onFocusRequestApplied?: (requestId: string) => void;
  /** 外部读取来源；缺省用当前 workspace 的服务。需保持引用稳定，变化会触发重新读取。 */
  readSource?: PreviewPaneReadSource;
  /** Markdown 打开时的默认视图；附件预览传 code（先看原文），工作区文件保持 preview。 */
  defaultMarkdownViewMode?: "preview" | "code";
}) {
  const { intl } = useZCodeIntl();
  const platform = usePlatform();
  const theme = useZCodeStore((state) => state.theme);
  const codePreviewSettings = useZCodeStore((state) => state.codePreviewSettings);
  const source = useMemo(
    () => (rawSource ? normalizeCodeViewerSource(rawSource) : null),
    [rawSource],
  );
  const sourceWorkspacePath = source?.workspacePath ?? workspacePath;
  const imageFileReference = useMemo(
    () =>
      readSource
        ? undefined
        : resolvePreviewPaneImageFileReference(
            source,
            workspacePath,
            markdownSelectionTarget?.workspaceKey,
          ),
    [readSource, source, workspacePath, markdownSelectionTarget?.workspaceKey],
  );
  const workspaceServices = useWorkspaceServices(
    sourceWorkspacePath,
    source?.workspaceRemoteSessionId,
    source?.workspaceIdentity,
  );
  const fileWatcherService = workspaceServices.fileWatcherService;
  const { fileService, mediaPreviewService } = readSource ?? workspaceServices;
  const sourceFilePath = source?.path;
  const loadImageDownloadSource = useCallback(async () => {
    if (!sourceFilePath) throw new Error("Image source path is unavailable");
    // SVG 文本预览按 UTF-8 解码；下载必须从同一来源 Host 读取原字节，保留其他编码及 XML 声明。
    const original = await fileService.readMediaPreview({ path: sourceFilePath });
    return `data:${original.mediaType};base64,${original.dataBase64}`;
  }, [fileService, sourceFilePath]);
  const [filePreview, setFilePreview] = useState<FileTextSlice | null>(null);
  const [fileTooLarge, setFileTooLarge] = useState(false);
  const [filePartial, setFilePartial] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingImagePreview, setLoadingImagePreview] = useState(false);
  const [imagePreview, setImagePreview] = useState<FileMediaPreview | null>(null);
  const [loadingMediaPreview, setLoadingMediaPreview] = useState(false);
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null);
  const [mediaPreviewId, setMediaPreviewId] = useState<string | null>(null);
  const mediaPreviewGenerationRef = useRef(0);
  const mediaRefreshAttemptedRef = useRef(false);
  const mediaRefreshInFlightRef = useRef(false);
  const mediaRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaPlaybackRestoreRef = useRef<{
    currentTime: number;
    paused: boolean;
    volume: number;
    muted: boolean;
  } | null>(null);
  const [loadingPdfPreview, setLoadingPdfPreview] = useState(false);
  const [pdfViewerSource, setPdfViewerSource] = useState<PdfViewerSource | null>(null);
  const [officePreview, setOfficePreview] = useState<FileBinaryPreview | null>(null);
  const [loadingOfficePreview, setLoadingOfficePreview] = useState(false);
  const [loadingPptxPreview, setLoadingPptxPreview] = useState(false);
  const [pptxPreviewData, setPptxPreviewData] = useState<ArrayBuffer | null>(null);
  const [validatedPptxReferenceNavigationRequestId, setValidatedPptxReferenceNavigationRequestId] =
    useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [markdownViewMode, setMarkdownViewMode] = useState<"preview" | "code">(
    defaultMarkdownViewMode,
  );
  const [svgViewMode, setSvgViewMode] = useState<"preview" | "code">("preview");
  const [wrapLongLinesOverride, setWrapLongLinesOverride] = useState<boolean | null>(null);
  // 用正在编辑的 path 而非 boolean 表示编辑态：source 对象引用变化但 path 未变时
  // （上游 store 重建 source）不应销毁编辑会话，否则会静默丢掉未保存改动。
  const [editSessionPath, setEditSessionPath] = useState<string | null>(null);
  const [editSessionDirty, setEditSessionDirty] = useState(false);
  // 每个 PreviewPane 实例一个稳定的会话 id：同一文件在多个 tab 中并存时，
  // unsavedEditGuard 需要能分别追踪各自的脏状态。
  const [editSessionId] = useState(() => nanoid());
  const [breadcrumbMaskState, setBreadcrumbMaskState] = useState<BreadcrumbMaskState>("none");
  const breadcrumbScrollRef = useRef<HTMLDivElement | null>(null);
  const breadcrumbContentRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const preservedScrollMetricsRef = useRef({
    scrollHeight: 0,
    scrollTop: 0,
  });
  // 与 filePreview state 同步更新：读取完成时用它区分首次打开和文件变更后的重读。
  const filePreviewRef = useRef<FileTextSlice | null>(null);
  // 文件变更后的重读记下的滚动位置，新内容提交后由滚动恢复 effect 消费。
  const pendingScrollRestoreRef = useRef<number | null>(null);
  const previousRenderHeavyContentRef = useRef(renderHeavyContent);
  const resolvedTheme = resolveTheme(theme);
  const codeTheme =
    resolvedTheme === "dark" ? codePreviewSettings.darkTheme : codePreviewSettings.lightTheme;
  const imageSource = useMemo(() => resolvePreviewPaneImageSource(source), [source]);
  const mediaSource = useMemo(() => resolvePreviewPaneMediaSource(source), [source]);
  const pdfSource = useMemo(() => resolvePreviewPanePdfSource(source), [source]);
  const officePreviewKind = useMemo(
    () => (source?.type === "file" ? getOfficeFilePreviewKind(source.path) : null),
    [source],
  );
  const pptxSource = useMemo(() => resolvePreviewPanePptxSource(source), [source]);
  const showDocumentHeaderDivider = shouldShowPreviewPaneHeaderDivider(source);
  const pptxSourcePath = pptxSource?.path ?? null;
  const pptxReferenceNavigation = pptxSource?.referenceNavigation ?? null;
  // 已打开的文件跟随磁盘内容：watcher 注册完成（ready）后才读，文件变更（reloadGeneration）时重读。
  const fileWatch = usePreviewFileWatch({
    filePath: resolvePreviewPaneWatchFilePath(source, readSource),
    source,
    fileWatcherService,
  });
  const fileWatchReady = fileWatch.ready;
  const fileReloadGeneration = fileWatch.reloadGeneration;
  // 尚未执行的文件链接定位仍由 CodeViewer 滚动（含内容刷新后的那一次），这时不做滚动恢复，
  // 避免两个写入方互相覆盖。
  const hasPendingFileLinkFocus = useMemo(
    () =>
      source?.type === "file" &&
      source.focusRequestId !== undefined &&
      source.focusRequestId !== appliedFocusRequestId &&
      resolveFileLinkFocusedRanges(source.lineRanges, filePreview?.content ?? "") !== null,
    [appliedFocusRequestId, filePreview, source],
  );
  const diffFilePreviewSource = useMemo(
    () =>
      source?.type === "patch" || source?.type === "multi-file-diff"
        ? createDiffSourceFilePreviewSource(source, sourceWorkspacePath)
        : null,
    [source, sourceWorkspacePath],
  );
  const fileSource =
    (source?.type === "file" || source?.type === "code-review") &&
    !imageSource &&
    !pdfSource &&
    !officePreviewKind &&
    !pptxSource &&
    !mediaSource
      ? source
      : null;
  const markdownEditAllowed =
    !fileSource?.path || !isMarkdownFilePath(fileSource.path) || markdownViewMode === "code";
  const svgEditAllowed =
    !fileSource?.path || !isSvgFilePath(fileSource.path) || svgViewMode === "code";
  // 编辑能力 = 平台能力 + 文件源 + Host 无损往返判定 + 当前处于源码视图。
  // 旧 Host / 二进制 / 超限 / 混合换行都会在 editCapability 上返回不可编辑原因。
  const canEditTextFile = Boolean(
    platform.canEditTextFiles &&
    source?.type === "file" &&
    fileSource &&
    filePreview?.editCapability?.editable &&
    markdownEditAllowed &&
    svgEditAllowed,
  );
  // 编辑态是否作用于当前 source：source 切换的瞬间 editSessionPath 仍是旧值，
  // 此时不能再把编辑器渲染到新文件上。
  const editSessionActive = editSessionPath !== null && editSessionPath === source?.path;
  // 平台带编辑能力、文件源本身可预览，但 Host 判定不可无损编辑时，
  // 仍渲染禁用入口并 hover 说明原因（spec 验收场景 7）；
  // markdown / SVG 的渲染视图不在此列——切到源码视图即可编辑，显示禁用原因反而误导。
  const editBlockReason =
    platform.canEditTextFiles &&
    source?.type === "file" &&
    fileSource &&
    markdownEditAllowed &&
    svgEditAllowed &&
    filePreview?.editCapability &&
    !filePreview.editCapability.editable
      ? (filePreview.editCapability.reason ?? "host-unsupported")
      : null;
  const codeCommentBucket = useMemo(
    () =>
      !readSource && source?.type !== "code-review" && source?.path && sourceWorkspacePath
        ? {
            workspacePath: sourceWorkspacePath,
            workspaceIdentity: source.workspaceIdentity,
            sourcePath: source.path,
          }
        : null,
    [readSource, source, sourceWorkspacePath],
  );
  const codeComments = useCodeCommentPreviewStore((state) =>
    // code-review 不读取 Composer 评论 store，但这里每次 selector 求值都不能返回新的 []，
    // 否则会破坏 useSyncExternalStore 的稳定 snapshot 契约并触发无限更新。
    codeCommentBucket ? state.getComments(codeCommentBucket) : EMPTY_CODE_COMMENT_PREVIEWS,
  );
  const addCodeCommentPreview = useCodeCommentPreviewStore((state) => state.addComment);
  const removeCodeCommentPreview = useCodeCommentPreviewStore((state) => state.removeComment);
  const breadcrumb = useMemo(
    () => (source ? buildCodeViewerBreadcrumb(source, sourceWorkspacePath) : null),
    [source, sourceWorkspacePath],
  );
  const canOpenDiffFilePreview = Boolean(diffFilePreviewSource && onOpenCodeViewer);
  const wrapLongLines = wrapLongLinesOverride ?? codePreviewSettings.wrapLongLines;
  const canCreateCodeComment = Boolean(
    !readSource && source?.type !== "code-review" && source?.path && sourceWorkspacePath,
  );
  const displayOptions = useMemo(
    () =>
      getPreviewPaneDisplayOptions(source, {
        markdownViewMode,
        svgViewMode,
      }),
    [markdownViewMode, source, svgViewMode],
  );
  const { canToggleCodeWrap, canToggleMarkdownView, canToggleSvgView, hasMoreMenu } =
    displayOptions;
  // 超过上限的 SVG 在渲染预览模式下不能用前部分：截断的 XML 拼成 data URL 后 <img> 解析失败，
  // 只会显示破图。渲染模式沿用整页过大提示（与 512KB 改动前一致），切到代码视图才显示前部分。
  // 判定条件与 PreviewPaneContent 中进入 SvgPreviewContent 的分支保持一致。
  const partialSvgRenderBlocked =
    filePartial &&
    source?.type !== "code-review" &&
    isSvgFilePath(source?.path) &&
    svgViewMode === "preview";
  const showPartialHint = filePartial && !partialSvgRenderBlocked;
  // 顶栏「打开」主按钮的动作，由 OpenSplitButton 回报；按钮没渲染或不可用（Web、手机远控、只读外部来源）
  // 时为 null。部分显示横条只用这一个来源决定是否显示「打开」，并直接调用它，不另写打开逻辑。
  const [headerOpenAction, setHeaderOpenAction] = useState<(() => void) | null>(null);
  // 函数不能直接交给 setState（会被当成 updater 调用），包一层。
  const handleHeaderOpenActionChange = useCallback(
    (action: (() => void) | null) => setHeaderOpenAction(() => action),
    [],
  );
  const codeCommentLabels = useMemo(
    () => ({
      addComment: intl.formatMessage({ id: "codeViewer.comment.add" }),
      addCommentTooltip: intl.formatMessage({
        id: "codeViewer.comment.addTooltip",
      }),
      commentPlaceholder: intl.formatMessage({
        id: "codeViewer.comment.placeholder",
      }),
      submitComment: intl.formatMessage({ id: "codeViewer.comment.submit" }),
      cancelComment: intl.formatMessage({ id: "common.cancel" }),
      deleteComment: intl.formatMessage({ id: "codeViewer.comment.delete" }),
      commentLine: intl.formatMessage({ id: "codeViewer.comment.line" }),
      commentRange: intl.formatMessage({ id: "codeViewer.comment.range" }),
    }),
    [intl],
  );
  // PDF / PPTX 的标签与 dwf 的 workflow-artifact tab 共用一份（见该 hook 的注释）：
  // 两个 labels 接口都是必填全字段，各写一份漏的不会是类型错误，而是一句没翻译的文案。
  const pdfViewerLabels = usePdfViewerLabels();
  const pptxViewerLabels = usePptxViewerLabels();

  useEffect(() => {
    if (!source) {
      return;
    }

    setMarkdownViewMode(
      source.type !== "code-review" && (isMarkdownSource(source) || isMarkdownFilePath(source.path))
        ? defaultMarkdownViewMode
        : "code",
    );
    setSvgViewMode(
      source.type !== "code-review" && (isSvgSource(source) || isSvgFilePath(source.path))
        ? "preview"
        : "code",
    );
    setWrapLongLinesOverride(null);
  }, [defaultMarkdownViewMode, source]);

  // 切换文件时退出编辑态。未保存保护收口在 useAppPanels 的 source 写入入口
  // （handleOpenCodeViewer / handleOpenCodeViewers / handleNavigateFileManager /
  // handleCloseCodeViewer / 工作区切换），这里只在绕过拦截时留下可观测证据，
  // 避免将来新增入口时静默丢改动而无从排查。
  useEffect(() => {
    if (editSessionPath === null || editSessionPath === source?.path) {
      return;
    }
    if (editSessionDirty) {
      logger.error(
        `[PreviewPane] 编辑会话被 source 切换销毁，存在未保存改动 editing=${editSessionPath} next=${source?.path ?? "none"}`,
      );
    }
    setEditSessionPath(null);
    setEditSessionDirty(false);
  }, [editSessionDirty, editSessionPath, source?.path]);

  // markdown / SVG 只有源码视图可编辑；切回渲染视图必须退出编辑态，
  // 否则编辑入口的可编辑判定会被绕过，渲染视图上仍挂着编辑器。
  // 正常的视图切换由菜单先走未保存确认，这里只兜底 source 切换等间接触发。
  useEffect(() => {
    if (editSessionPath === null || editSessionPath !== source?.path || !fileSource?.path) {
      return;
    }
    const isRenderedMarkdown = isMarkdownFilePath(fileSource.path) && markdownViewMode !== "code";
    const isRenderedSvg = isSvgFilePath(fileSource.path) && svgViewMode !== "code";
    if (!isRenderedMarkdown && !isRenderedSvg) {
      return;
    }
    if (editSessionDirty) {
      logger.warn(
        `[PreviewPane] 切回渲染视图时退出编辑态，存在未保存改动 path=${editSessionPath}`,
      );
    }
    setEditSessionPath(null);
    setEditSessionDirty(false);
  }, [
    editSessionDirty,
    editSessionPath,
    fileSource?.path,
    markdownViewMode,
    source?.path,
    svgViewMode,
  ]);

  const handleSubmitCodeComment = useCallback(
    (params: { range: CodeCommentRange; selectedText: string; comment: string }) => {
      if (!source?.path || !sourceWorkspacePath) {
        return;
      }

      const normalizedComment = params.comment.trim();
      const commentId = nanoid();
      dispatchCodeCommentAddToChat({
        id: commentId,
        workspacePath: sourceWorkspacePath,
        workspaceIdentity: source.workspaceIdentity,
        sourcePath: source.path,
        sourceTitle: source.title,
        startLine: params.range.startLine,
        endLine: params.range.endLine,
        selectedText: params.selectedText,
        comment: normalizedComment,
        contextLabel: intl.formatMessage({
          id: "codeViewer.comment.contextLabel",
        }),
        commentLabel: intl.formatMessage({
          id: "codeViewer.comment.commentLabel",
        }),
      });
      if (
        isCodeCommentMarkedRemoved({
          id: commentId,
          workspacePath: sourceWorkspacePath,
          workspaceIdentity: source.workspaceIdentity,
        })
      ) {
        return;
      }
      addCodeCommentPreview({
        workspacePath: sourceWorkspacePath,
        workspaceIdentity: source.workspaceIdentity,
        sourcePath: source.path,
        comment: {
          id: commentId,
          sourcePath: source.path,
          sourceTitle: source.title,
          startLine: params.range.startLine,
          endLine: params.range.endLine,
          selectedText: params.selectedText,
          comment: normalizedComment,
        },
      });
    },
    [addCodeCommentPreview, intl, source, sourceWorkspacePath],
  );

  const handleDeleteCodeComment = useCallback(
    (commentId: string) => {
      if (!source?.path || !sourceWorkspacePath) {
        return;
      }
      removeCodeCommentPreview({
        workspacePath: sourceWorkspacePath,
        workspaceIdentity: source.workspaceIdentity,
        sourcePath: source.path,
        id: commentId,
      });
      dispatchCodeCommentRemoveFromChat({
        id: commentId,
        workspacePath: sourceWorkspacePath,
        workspaceIdentity: source.workspaceIdentity,
      });
    },
    [removeCodeCommentPreview, source, sourceWorkspacePath],
  );

  const rememberScrollMetrics = useCallback(() => {
    const metrics = readPreviewPaneScrollMetrics(scrollContainerRef.current);
    if (!metrics) {
      return;
    }

    preservedScrollMetricsRef.current = metrics;
  }, []);

  useLayoutEffect(() => {
    const viewport = breadcrumbScrollRef.current;
    if (!viewport) {
      return;
    }

    // 交互说明：长路径首次打开时，用户最关心的是末尾文件名。
    // 这里在 breadcrumb 内容变更后只初始化滚到最右侧，后续用户手动滚动不再强行回弹。
    const frameId = requestAnimationFrame(() => {
      viewport.scrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    });

    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [breadcrumb, headerContainer]);

  useLayoutEffect(() => {
    const viewport = breadcrumbScrollRef.current;
    const content = breadcrumbContentRef.current;
    if (!viewport || !content) {
      setBreadcrumbMaskState("none");
      return;
    }

    const updateMaskState = () => {
      // 面包屑会把父级目录滚出左侧，但至少保留末段文件名的宽度（上限为顶栏一半，保证「打开」
      // 按钮放得下）。这样顶栏空间不够时，先收缩、省略的是部分显示提示，而不是文件名。
      const fileLabel = content.lastElementChild;
      if (fileLabel instanceof HTMLElement) {
        viewport.style.minWidth = `min(${fileLabel.offsetWidth + BREADCRUMB_FILE_LABEL_PADDING_PX}px, 50%)`;
      }
      const maxScrollLeft = viewport.scrollWidth - viewport.clientWidth;
      if (maxScrollLeft <= 1) {
        setBreadcrumbMaskState("none");
        return;
      }

      const hasHiddenLeft = viewport.scrollLeft > 1;
      const hasHiddenRight = viewport.scrollLeft < maxScrollLeft - 1;
      setBreadcrumbMaskState(
        hasHiddenLeft && hasHiddenRight
          ? "both"
          : hasHiddenLeft
            ? "left"
            : hasHiddenRight
              ? "right"
              : "none",
      );
    };

    // Bugfix：面包屑变窄（面板缩窄、部分显示提示出现）时 scrollLeft 不变，末段文件名会被挤出右侧。
    // 用户没有主动往左滚时保持贴住最右侧；用户滚开后不再强行回弹。
    let pinnedToEnd = true;
    const handleScroll = () => {
      pinnedToEnd = viewport.scrollLeft >= viewport.scrollWidth - viewport.clientWidth - 1;
      updateMaskState();
    };
    const handleResize = () => {
      if (pinnedToEnd) {
        viewport.scrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      }
      updateMaskState();
    };

    // RAF-based debounce to coalesce resize events
    let rafId: number | null = null;
    let latestCallback = handleResize;
    const debouncedUpdate = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        latestCallback();
      });
    };

    updateMaskState();
    viewport.addEventListener("scroll", handleScroll, { passive: true });

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", debouncedUpdate);
      return () => {
        viewport.removeEventListener("scroll", handleScroll);
        window.removeEventListener("resize", debouncedUpdate);
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }

    const resizeObserver = new ResizeObserver(() => {
      latestCallback = handleResize;
      debouncedUpdate();
    });
    resizeObserver.observe(viewport);
    resizeObserver.observe(content);
    window.addEventListener("resize", debouncedUpdate);

    return () => {
      viewport.removeEventListener("scroll", handleScroll);
      resizeObserver.disconnect();
      window.removeEventListener("resize", debouncedUpdate);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [breadcrumb, headerContainer]);

  // 切换文件或读取来源：清空上一份内容、回到顶部并进入加载态。fileService 或 intl 变化时下面的
  // 读取 effect 会重读，这里先清空。文件变更后的重读不经过这里，旧内容保留到新内容读完
  // （docs/ui/preview-pane.md「文件变更自动刷新」）。
  useEffect(() => {
    pendingScrollRestoreRef.current = null;
    filePreviewRef.current = null;
    preservedScrollMetricsRef.current = {
      scrollHeight: 0,
      scrollTop: 0,
    };
    setFilePreview(null);
    setFileTooLarge(false);
    setFilePartial(false);
    setError(null);
    setLoadingInitial(Boolean(fileSource));
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [fileService, fileSource, intl]);

  // 首次打开与每次文件变更事件共用同一个读取；目录 watcher 注册完成（ready）后才读。
  useEffect(() => {
    if (!fileSource || !fileWatchReady) {
      return;
    }
    let disposed = false;

    // 把传输分块直接当成多个文档解码和渲染，会在 UTF-8 字符中间产生乱码，
    // 同时让每块行号从 1 重置。文本预览只从 offset 0 读取 service 允许的上限这一段，不拼接分块；
    // 超过上限时由 resolvePreviewPaneTextFileResult 截到完整行并标记为部分显示。
    void fileService
      .readTextFile({
        path: fileSource.path,
        offset: 0,
        length: FILE_VIEWER_MAX_TEXT_BYTES,
      })
      .then((result) => {
        if (disposed) {
          return;
        }

        const nextFileState = resolvePreviewPaneTextFileResult(result);
        // 文件变更后的重读：记下当前位置，新内容提交后由滚动恢复 effect 还原。
        if (filePreviewRef.current !== null) {
          pendingScrollRestoreRef.current = scrollContainerRef.current?.scrollTop ?? null;
        }
        filePreviewRef.current = nextFileState.filePreview;
        setFilePreview(nextFileState.filePreview);
        setFileTooLarge(nextFileState.fileTooLarge);
        setFilePartial(nextFileState.filePartial);
        setError(null);
      })
      .catch((readError: unknown) => {
        if (disposed) {
          return;
        }

        logger.error(`[PreviewPane] 读取文件失败 path=${fileSource.path}:`, readError);
        // 读不到（含文件被删除）时清空内容并显示错误；目录 watcher 保留，文件恢复后自动回显。
        filePreviewRef.current = null;
        pendingScrollRestoreRef.current = null;
        setFilePreview(null);
        setFileTooLarge(false);
        setFilePartial(false);
        setError(
          isPreviewPaneMissingFileError(readError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : readError instanceof Error
              ? readError.message
              : String(readError),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingInitial(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, fileSource, fileWatchReady, fileReloadGeneration, intl]);

  // 切换图片：清空上一张并进入加载态。文件变更后的重读不经过这里，旧图片保留到新图片读完。
  useEffect(() => {
    setImagePreview(null);
    setLoadingImagePreview(Boolean(imageSource));
    setError(null);
  }, [fileService, imageSource, intl]);

  // 首次打开与每次文件变更事件共用同一个读取；目录 watcher 注册完成（ready）后才读。
  useEffect(() => {
    if (!imageSource || !fileWatchReady) {
      return;
    }
    let disposed = false;

    void fileService
      .readMediaPreview({ path: imageSource.path })
      .then((result) => {
        if (disposed) {
          return;
        }

        setImagePreview(result);
        setError(null);
      })
      .catch((previewError: unknown) => {
        if (disposed) {
          return;
        }

        logger.error(`[PreviewPane] 读取图片预览失败 path=${imageSource.path}:`, previewError);
        setImagePreview(null);
        setError(
          isPreviewPaneMissingFileError(previewError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : previewError instanceof Error
              ? previewError.message
              : String(previewError),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingImagePreview(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, imageSource, fileWatchReady, fileReloadGeneration, intl]);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | null = null;
    let preparedPreviewId: string | null = null;
    const generation = ++mediaPreviewGenerationRef.current;

    if (!mediaSource) {
      setLoadingMediaPreview(false);
      setMediaPreviewUrl(null);
      setMediaPreviewId(null);
      mediaRefreshAttemptedRef.current = false;
      if (mediaRefreshTimerRef.current) clearTimeout(mediaRefreshTimerRef.current);
      mediaRefreshTimerRef.current = null;
      mediaPlaybackRestoreRef.current = null;
      return () => {
        disposed = true;
      };
    }

    setLoadingMediaPreview(true);
    setMediaPreviewUrl(null);
    setMediaPreviewId(null);
    setError(null);
    mediaRefreshAttemptedRef.current = false;
    mediaRefreshInFlightRef.current = false;
    if (mediaRefreshTimerRef.current) clearTimeout(mediaRefreshTimerRef.current);
    mediaRefreshTimerRef.current = null;
    mediaPlaybackRestoreRef.current = null;
    if (!mediaPreviewService) {
      setLoadingMediaPreview(false);
      setError(intl.formatMessage({ id: "codeViewer.mediaUnavailable" }));
      return () => {
        disposed = true;
      };
    }

    void mediaPreviewService
      .prepare({
        path: mediaSource.path,
        expectedKind: mediaSource.kind,
      })
      .then((preview) => {
        const previewId = "previewId" in preview ? preview.previewId : null;
        if (previewId) preparedPreviewId = previewId;
        if (disposed || generation !== mediaPreviewGenerationRef.current) {
          if (previewId && mediaPreviewService?.release) {
            void mediaPreviewService.release({ previewId }).catch(() => undefined);
          }
          return;
        }
        if ("url" in preview) {
          if (previewId) setMediaPreviewId(previewId);
          setMediaPreviewUrl(preview.url);
        } else {
          objectUrl = URL.createObjectURL(
            new Blob([decodeBase64ToArrayBuffer(preview.dataBase64)], {
              type: preview.mediaType,
            }),
          );
          setMediaPreviewUrl(objectUrl);
        }
      })
      .catch((previewError: unknown) => {
        if (disposed || generation !== mediaPreviewGenerationRef.current) return;
        logger.error("[PreviewPane] 读取媒体预览失败", {
          path: mediaSource.path,
          error: previewError instanceof Error ? previewError.message : String(previewError),
        });
        setError(
          isPreviewPaneMissingFileError(previewError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : previewError instanceof Error
              ? previewError.message
              : String(previewError),
        );
      })
      .finally(() => {
        if (!disposed && generation === mediaPreviewGenerationRef.current) {
          setLoadingMediaPreview(false);
        }
      });

    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (mediaRefreshTimerRef.current) clearTimeout(mediaRefreshTimerRef.current);
      mediaRefreshTimerRef.current = null;
      if (preparedPreviewId && mediaPreviewService?.release) {
        void mediaPreviewService.release({ previewId: preparedPreviewId }).catch(() => undefined);
      }
    };
  }, [intl, mediaPreviewService, mediaSource]);

  const handleMediaError = useCallback(
    (event: SyntheticEvent<HTMLMediaElement>) => {
      const mediaElement = event.currentTarget;
      const refreshPlaybackUrl = mediaPreviewService?.refreshPlaybackUrl;
      if (!mediaPreviewId || !refreshPlaybackUrl) {
        setError(
          intl.formatMessage({
            id: resolveMediaPlaybackErrorMessageId(mediaElement.error?.code),
          }),
        );
        return;
      }
      if (mediaRefreshAttemptedRef.current || mediaRefreshInFlightRef.current) {
        setError(intl.formatMessage({ id: "codeViewer.mediaLoadFailed" }));
        return;
      }

      mediaRefreshAttemptedRef.current = true;
      const generation = mediaPreviewGenerationRef.current;
      mediaPlaybackRestoreRef.current = {
        currentTime: Number.isFinite(mediaElement.currentTime) ? mediaElement.currentTime : 0,
        paused: mediaElement.paused,
        volume: mediaElement.volume,
        muted: mediaElement.muted,
      };
      setError(null);
      mediaRefreshTimerRef.current = setTimeout(() => {
        mediaRefreshTimerRef.current = null;
        if (generation !== mediaPreviewGenerationRef.current) return;
        mediaRefreshInFlightRef.current = true;
        void refreshPlaybackUrl({ previewId: mediaPreviewId })
          .then(({ url }) => {
            if (generation === mediaPreviewGenerationRef.current) setMediaPreviewUrl(url);
          })
          .catch(() => {
            if (generation === mediaPreviewGenerationRef.current) {
              setError(intl.formatMessage({ id: "codeViewer.mediaLoadFailed" }));
            }
          })
          .finally(() => {
            mediaRefreshInFlightRef.current = false;
          });
      }, 500);
    },
    [intl, mediaPreviewId, mediaPreviewService],
  );

  const handleMediaLoadedMetadata = useCallback((event: SyntheticEvent<HTMLMediaElement>) => {
    const restore = mediaPlaybackRestoreRef.current;
    if (!restore) return;
    const mediaElement = event.currentTarget;
    mediaElement.volume = restore.volume;
    mediaElement.muted = restore.muted;
    try {
      mediaElement.currentTime = restore.currentTime;
    } catch {
      // 媒体元数据尚未完全就绪时由浏览器稍后继续处理，不阻断播放器加载。
    }
    if (!restore.paused) void mediaElement.play().catch(() => undefined);
    mediaPlaybackRestoreRef.current = null;
  }, []);

  useEffect(() => {
    let disposed = false;

    if (!pdfSource) {
      setPdfViewerSource(null);
      setLoadingPdfPreview(false);
      return () => {
        disposed = true;
      };
    }

    if (!fileWatchReady) {
      // 目录 watcher 注册完成前不读取（先监听后读），先回到加载态。
      setPdfViewerSource(null);
      setLoadingPdfPreview(true);
      setError(null);
      return () => {
        disposed = true;
      };
    }

    setLoadingPdfPreview(true);
    setPdfViewerSource(null);
    setError(null);

    const path = pdfSource.path;
    const readWholeFile = async (totalBytes: number): Promise<Uint8Array | null> => {
      const chunks: Uint8Array[] = [];
      let offset = 0;
      while (offset < totalBytes) {
        const chunk = await fileService.readFileRange({
          path,
          offset,
          length: PDF_RANGE_CHUNK_BYTES,
        });
        if (disposed) {
          return null;
        }
        if (chunk.length === 0) {
          // 读取期间文件被截断时按已读部分返回，交给 pdf.js 判定完整性，避免死循环
          break;
        }
        chunks.push(chunk);
        offset += chunk.length;
      }
      const data = new Uint8Array(offset);
      let position = 0;
      for (const chunk of chunks) {
        data.set(chunk, position);
        position += chunk.length;
      }
      return data;
    };

    void (async () => {
      const fileStat = await fileService.stat({ path });
      if (disposed) {
        return;
      }

      if (typeof fileStat.size !== "number") {
        // 版本偏差兜底：旧远端 stat 不返回 size，也一定没有 readFileRange，
        // 回退整档 base64 的旧通道（保留其 8MB 上限，超限走 catch 报错文案）。
        const preview = await fileService.readMediaPreview({ path });
        if (disposed) {
          return;
        }
        setPdfViewerSource(`data:application/pdf;base64,${preview.dataBase64}`);
        return;
      }

      if (fileStat.size <= PDF_FULL_READ_MAX_BYTES) {
        const data = await readWholeFile(fileStat.size);
        if (!disposed && data) {
          setPdfViewerSource(data);
        }
        return;
      }

      const totalBytes = fileStat.size;
      setPdfViewerSource({
        totalBytes,
        requestRange: (offset, length) => fileService.readFileRange({ path, offset, length }),
      });
    })()
      .catch((previewError: unknown) => {
        if (disposed) {
          return;
        }

        logger.error(`[PreviewPane] 读取 PDF 预览失败 path=${path}:`, previewError);
        setError(
          isPreviewPaneMissingFileError(previewError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : previewError instanceof Error
              ? previewError.message
              : String(previewError),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingPdfPreview(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, fileWatchReady, fileReloadGeneration, pdfSource, intl]);

  useEffect(() => {
    let disposed = false;

    if (!officePreviewKind || source?.type !== "file") {
      setOfficePreview(null);
      setLoadingOfficePreview(false);
      return () => {
        disposed = true;
      };
    }

    if (!fileWatchReady) {
      // 目录 watcher 注册完成前不读取（先监听后读），先回到加载态。
      setOfficePreview(null);
      setLoadingOfficePreview(true);
      setError(null);
      return () => {
        disposed = true;
      };
    }

    setLoadingOfficePreview(true);
    setOfficePreview(null);
    setError(null);

    void fileService
      .readBinaryPreview({ path: source.path })
      .then((result) => {
        if (!disposed) {
          setOfficePreview(result);
        }
      })
      .catch((previewError: unknown) => {
        if (disposed) {
          return;
        }

        logger.error("[PreviewPane] 读取 Office 文件预览失败", {
          path: source.path,
          error: previewError instanceof Error ? previewError.message : String(previewError),
        });
        setError(
          isPreviewPaneMissingFileError(previewError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : isPreviewPaneFileTooLargeError(previewError)
              ? intl.formatMessage({ id: "codeViewer.officeTooLarge" })
              : previewError instanceof Error
                ? previewError.message
                : String(previewError),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingOfficePreview(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, fileWatchReady, fileReloadGeneration, intl, officePreviewKind, source]);

  useEffect(() => {
    const navigation = pptxReferenceNavigation;
    if (!navigation || !pptxSourcePath) {
      setValidatedPptxReferenceNavigationRequestId(null);
      return;
    }
    let disposed = false;
    setValidatedPptxReferenceNavigationRequestId(null);
    void fileService
      .stat({ path: pptxSourcePath })
      .then(() => {
        if (!disposed) {
          setValidatedPptxReferenceNavigationRequestId(navigation.requestId);
        }
      })
      .catch((navigationError: unknown) => {
        if (!disposed && shouldToastPptxReferenceFileMissing(pptxSource, navigationError)) {
          toast(
            intl.formatMessage({
              id: "chat.pptxElements.previewFileMissing",
            }),
          );
        }
      });
    return () => {
      disposed = true;
    };
  }, [fileService, intl, pptxReferenceNavigation, pptxSource, pptxSourcePath]);

  useEffect(() => {
    let disposed = false;

    if (!pptxSourcePath) {
      setPptxPreviewData(null);
      setLoadingPptxPreview(false);
      return () => {
        disposed = true;
      };
    }

    if (!fileWatchReady) {
      setPptxPreviewData(null);
      setLoadingPptxPreview(true);
      setError(null);
      return () => {
        disposed = true;
      };
    }

    setLoadingPptxPreview(true);
    setPptxPreviewData(null);
    setError(null);

    const path = pptxSourcePath;
    void (async () => {
      const fileStat = await fileService.stat({ path });
      if (disposed) {
        return;
      }

      if (typeof fileStat.size !== "number") {
        // 兼容旧远端：旧 Host 没有 size/range 能力，只能使用现有 8MB base64 通道。
        const preview = await fileService.readMediaPreview({ path });
        if (!disposed) {
          setPptxPreviewData(decodeBase64ToArrayBuffer(preview.dataBase64));
        }
        return;
      }

      if (isPptxPreviewFileTooLarge(fileStat.size)) {
        setError(intl.formatMessage({ id: "codeViewer.pptx.fileTooLarge" }));
        return;
      }

      const data = await readPptxPreviewData({
        fileSize: fileStat.size,
        readRange: (offset, length) => fileService.readFileRange({ path, offset, length }),
        isDisposed: () => disposed,
      });
      if (disposed || !data) {
        return;
      }

      // 文件可能在分段读取期间被替换成另一个大小不同的版本；再次 stat 可以阻止把旧版本的
      // 前缀当作完整 PPTX 解析。相同大小的内容替换仍需 Host 提供 fingerprint 才能检测，暂不扩展现有协议。
      const currentFileStat = await fileService.stat({ path });
      if (disposed) {
        return;
      }
      assertPptxPreviewDataComplete({
        expectedBytes: fileStat.size,
        actualBytes: data.byteLength,
        observedFileSize: currentFileStat.size,
      });

      setPptxPreviewData(data);
    })()
      .catch((previewError: unknown) => {
        if (disposed) {
          return;
        }

        if (isPptxPreviewIncompleteFileError(previewError)) {
          logger.warn("[PreviewPane] PPTX 文件读取不完整，已阻止解析残缺数据", {
            path,
            expectedBytes: previewError.expectedBytes,
            actualBytes: previewError.actualBytes,
            observedFileSize: previewError.observedFileSize,
          });
        } else {
          logger.error(`[PreviewPane] 读取 PPTX 预览失败 path=${path}:`, previewError);
        }
        // 旧 Host 的 8MB base64 通道会把绝对路径拼进英文超限错误；原样展示既误导
        // 用户又泄漏远端目录。这里保留真实的 8MB 兼容边界，并对其它错误只展示文件名。
        setError(
          resolvePptxPreviewReadErrorMessage(previewError, {
            sourcePath: path,
            fileMissingMessage: intl.formatMessage({ id: "codeViewer.fileMissing" }),
            legacyFileTooLargeMessage: intl.formatMessage({
              id: "codeViewer.pptx.legacyFileTooLarge",
            }),
            incompleteFileMessage: intl.formatMessage({ id: "codeViewer.pptx.incomplete" }),
          }),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingPptxPreview(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, intl, fileWatchReady, fileReloadGeneration, pptxSourcePath]);

  const handlePreviewContentScroll = useCallback(() => {
    rememberScrollMetrics();
  }, [rememberScrollMetrics]);

  // 文件变更后的重读会让 CodeViewer 按内容哈希重新挂载，滚动位置随之丢失。代码行在 Shadow DOM
  // 里异步渲染，高度要等几帧才回来，所以按帧恢复，直到够得着目标位置。
  useLayoutEffect(() => {
    const targetScrollTop = pendingScrollRestoreRef.current;
    pendingScrollRestoreRef.current = null;
    if (targetScrollTop === null || targetScrollTop <= 0 || hasPendingFileLinkFocus) {
      return;
    }
    let frameId = 0;
    let attempts = 0;
    const restoreScrollTop = () => {
      const container = scrollContainerRef.current;
      // 重内容没有渲染（后台标签、面板收起）时没有滚动容器，位置由侧边面板原有的折叠恢复逻辑负责。
      if (!container) {
        return;
      }
      container.scrollTop = Math.min(
        targetScrollTop,
        Math.max(0, container.scrollHeight - container.clientHeight),
      );
      attempts += 1;
      if (
        container.scrollTop >= targetScrollTop ||
        attempts >= PREVIEW_PANE_SCROLL_RESTORE_MAX_FRAMES
      ) {
        rememberScrollMetrics();
        return;
      }
      frameId = requestAnimationFrame(restoreScrollTop);
    };
    frameId = requestAnimationFrame(restoreScrollTop);
    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [filePreview, hasPendingFileLinkFocus, rememberScrollMetrics]);

  useLayoutEffect(() => {
    if (!renderHeavyContent) {
      return;
    }

    if (!previousRenderHeavyContentRef.current) {
      return;
    }

    rememberScrollMetrics();
  }, [filePreview, rememberScrollMetrics, renderHeavyContent, source]);

  useLayoutEffect(() => {
    const wasRenderingHeavyContent = previousRenderHeavyContentRef.current;
    previousRenderHeavyContentRef.current = renderHeavyContent;

    if (!renderHeavyContent) {
      return;
    }

    if (wasRenderingHeavyContent) {
      return;
    }

    const container = scrollContainerRef.current;
    const preservedScrollTop = preservedScrollMetricsRef.current.scrollTop;
    if (!container || preservedScrollTop <= 0) {
      return;
    }

    const frameId = requestAnimationFrame(() => {
      container.scrollTop = Math.min(
        preservedScrollTop,
        Math.max(0, container.scrollHeight - container.clientHeight),
      );
    });

    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [renderHeavyContent, source]);

  // 用户取消时不写入 viewMode，受控的 RadioGroup 会自动回到原选项；
  // 早退必须位于 Hook 之后，Hook 依赖只取 editSessionPath。
  const switchViewModeGuarded = useCallback(
    (next: "preview" | "code", apply: (value: "preview" | "code") => void) => {
      if (next === "preview" && editSessionPath !== null) {
        void confirmAllUnsavedSessions().then((allowed) => {
          if (allowed) apply(next);
        });
        return;
      }
      apply(next);
    },
    [editSessionPath],
  );

  if (!source) {
    return null;
  }

  const handleOpenDiffFilePreview = () => {
    if (!diffFilePreviewSource) {
      return;
    }

    onOpenCodeViewer?.(diffFilePreviewSource);
  };

  const deferredBodyStyle: CSSProperties | undefined =
    !renderHeavyContent && preservedScrollMetricsRef.current.scrollHeight > 0
      ? {
          height: `${preservedScrollMetricsRef.current.scrollHeight}px`,
        }
      : undefined;

  // markdown / SVG 切到渲染视图会退出编辑态，因此切换前先走未保存确认；
  const viewMenuItems = hasMoreMenu ? (
    <>
      {canToggleMarkdownView ? (
        <>
          <DropdownMenuLabel>
            {intl.formatMessage({ id: "codeViewer.markdownMode" })}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={markdownViewMode}
            onValueChange={(value) => {
              switchViewModeGuarded(value as "preview" | "code", setMarkdownViewMode);
            }}
          >
            <DropdownMenuRadioItem value="preview">
              <EyeIcon className="size-4" />
              {intl.formatMessage({
                id: "codeViewer.markdownPreview",
              })}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="code">
              <FileCode2Icon className="size-4" />
              {intl.formatMessage({
                id: "codeViewer.markdownSource",
              })}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </>
      ) : null}
      {canToggleSvgView ? (
        <>
          {canToggleMarkdownView ? <DropdownMenuSeparator /> : null}
          <DropdownMenuLabel>{intl.formatMessage({ id: "codeViewer.svgMode" })}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={svgViewMode}
            onValueChange={(value) => {
              switchViewModeGuarded(value as "preview" | "code", setSvgViewMode);
            }}
          >
            <DropdownMenuRadioItem value="preview">
              <EyeIcon className="size-4" />
              {intl.formatMessage({ id: "codeViewer.svgPreview" })}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="code">
              <FileCode2Icon className="size-4" />
              {intl.formatMessage({ id: "codeViewer.svgSource" })}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </>
      ) : null}
      {canToggleCodeWrap ? (
        <>
          {canToggleMarkdownView || canToggleSvgView ? <DropdownMenuSeparator /> : null}
          <DropdownMenuCheckboxItem
            checked={wrapLongLines}
            onCheckedChange={(checked) => {
              setWrapLongLinesOverride(Boolean(checked));
            }}
          >
            <FileCode2Icon className="size-4" />
            {intl.formatMessage({ id: "codeViewer.wrapLines" })}
          </DropdownMenuCheckboxItem>
        </>
      ) : null}
    </>
  ) : null;

  const header = (
    <div
      className={cn(
        "flex h-10 min-w-0 shrink-0 items-center gap-2",
        !headerContainer && "bg-surface/30",
        !headerContainer && showDocumentHeaderDivider && "border-b border-border",
      )}
    >
      <div
        ref={breadcrumbScrollRef}
        className={cn(
          "min-w-0 flex-1 overflow-x-auto !scrollbar-hide",
          BREADCRUMB_MASK_CLASS_BY_STATE[breadcrumbMaskState],
        )}
      >
        <div
          ref={breadcrumbContentRef}
          className="flex min-w-max items-center px-3 gap-0.5 text-ui-base text-foreground-subtle"
        >
          {breadcrumb?.rootLabel ? (
            <span className="shrink-0 text-foreground-subtle">{breadcrumb.rootLabel}</span>
          ) : null}
          {breadcrumb?.rootLabel ? (
            <ChevronRightIcon className="size-3.5 shrink-0 text-foreground-subtlest" />
          ) : null}
          {breadcrumb?.parentSegments.map((segment, index) => (
            <Fragment key={`${segment}-${index}`}>
              <span className="shrink-0">{segment}</span>
              <ChevronRightIcon className="size-3.5 shrink-0 text-foreground-subtlest" />
            </Fragment>
          ))}

          <span className="inline-flex min-w-0 items-center gap-1 text-foreground">
            {breadcrumb?.fileIconSrc ? (
              <FileDisplayIcon src={breadcrumb.fileIconSrc} size={14} className="shrink-0" />
            ) : null}
            <span className="truncate">{breadcrumb?.fileLabel ?? source.title}</span>
            {editSessionActive && editSessionDirty ? (
              // 纯装饰的 span 上 aria-label 不会被朗读，必须给 role 才能暴露可访问名。
              <span
                role="img"
                className="size-1.5 shrink-0 rounded-full bg-foreground"
                aria-label={intl.formatMessage({ id: "codeViewer.edit.unsaved" })}
              />
            ) : null}
          </span>
        </div>
      </div>

      {showPartialHint ? (
        // 部分显示提示放在「打开」左边。面包屑最小宽度保住文件名（见 breadcrumb 宽度 effect），
        // 右侧按钮组 shrink-0；空间不够时只剩这条提示收缩并省略。
        <span
          data-testid={TID_PREVIEW_PANE_PARTIAL_HINT}
          className="min-w-0 truncate text-ui-sm text-warning"
          title={intl.formatMessage({ id: "codeViewer.partialPreviewHint" })}
        >
          {intl.formatMessage({ id: "codeViewer.partialPreview" })}
        </span>
      ) : null}

      <div className="flex shrink-0 pr-1.5 items-center gap-2">
        {canEditTextFile && !editSessionActive ? (
          <Button
            type="button"
            size="default"
            variant="ghost"
            className="shrink-0 rounded-lg text-foreground-subtle hover:text-foreground"
            onClick={() => {
              if (source?.type === "file" && source.path) {
                setEditSessionPath(source.path);
              }
            }}
            title={intl.formatMessage({ id: "codeViewer.edit.enter" })}
            aria-label={intl.formatMessage({ id: "codeViewer.edit.enter" })}
          >
            <PencilIcon className="size-3.5" data-icon="inline-start" />
            <span>{intl.formatMessage({ id: "codeViewer.edit.enter" })}</span>
          </Button>
        ) : null}
        {editBlockReason ? (
          // 不可编辑时保留入口并说明原因，避免用户以为功能缺失（spec 验收场景 7）。
          <Button
            type="button"
            size="default"
            variant="ghost"
            className="shrink-0 rounded-lg text-foreground-subtle"
            disabled
            title={intl.formatMessage({ id: EDIT_BLOCK_REASON_MESSAGE_ID[editBlockReason] })}
            aria-label={intl.formatMessage({ id: EDIT_BLOCK_REASON_MESSAGE_ID[editBlockReason] })}
          >
            <PencilIcon className="size-3.5" data-icon="inline-start" />
            <span>{intl.formatMessage({ id: "codeViewer.edit.enter" })}</span>
          </Button>
        ) : null}
        {canOpenDiffFilePreview ? (
          <Button
            type="button"
            size="default"
            variant="ghost"
            className="shrink-0 rounded-lg text-foreground-subtle hover:text-foreground"
            data-diff-source-preview-trigger
            onClick={handleOpenDiffFilePreview}
            title={intl.formatMessage({
              id: "codeViewer.openSourcePreview",
            })}
            aria-label={intl.formatMessage({
              id: "codeViewer.openSourcePreview",
            })}
          >
            <FileCode2Icon className="size-3.5" data-icon="inline-start" />
            <span>
              {intl.formatMessage({
                id: "codeViewer.openSourcePreview",
              })}
            </span>
          </Button>
        ) : null}
        {/* 无路径内容和外部只读来源没有文件动作；保留唯一的视图入口。有路径文件统一收进 Open 下拉。 */}
        {(!source.path || readSource) && viewMenuItems ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-md"
                variant="ghost"
                className="shrink-0 text-foreground-subtle hover:text-foreground"
                aria-label={intl.formatMessage({ id: "common.more" })}
                title={intl.formatMessage({ id: "common.more" })}
              >
                <Ellipsis className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-1rem)]">
              {viewMenuItems}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {source.path && !readSource && (
          <OpenSplitButton
            openDefaultOnPrimary
            viewMenuItems={viewMenuItems}
            target={{
              type: "file",
              path: source.path,
              title: source.title,
              label: getPathLeaf(source.path),
              // 文件菜单沿用预览已解析的工作区，避免仅传入外层 workspacePath 时丢失来源。
              previewSource:
                source.type === "repository-review"
                  ? source
                  : { ...source, workspacePath: sourceWorkspacePath },
            }}
            onOpenCodeViewer={onOpenCodeViewer}
            onPrimaryActionChange={handleHeaderOpenActionChange}
          />
        )}
      </div>
    </div>
  );

  return (
    <aside
      data-testid={TID_PREVIEW_PANE}
      className="flex h-full flex-col overflow-hidden bg-background"
    >
      {headerContainer ? createPortal(header, headerContainer) : header}
      <div className="min-h-0 flex-1">
        {editSessionActive && source?.type === "file" && fileSource ? (
          <PreviewPaneTextEditor
            key={source.path}
            path={source.path}
            sessionId={editSessionId}
            workspacePath={sourceWorkspacePath}
            // 编辑需要完整 IFileService（readTextEditSnapshot 等）；readSource 注入的只读子集不开放编辑。
            fileService={workspaceServices.fileService}
            fileWatcherService={fileWatcherService}
            dark={resolvedTheme === "dark"}
            onDirtyChange={setEditSessionDirty}
            onExit={() => {
              setEditSessionPath(null);
              setEditSessionDirty(false);
            }}
          />
        ) : renderHeavyContent ? (
          <PreviewPaneContent
            source={pptxSource ?? imageSource ?? pdfSource ?? mediaSource ?? source}
            filePreview={filePreview}
            fileTooLarge={fileTooLarge || partialSvgRenderBlocked}
            filePartial={showPartialHint}
            onOpenPartialFile={headerOpenAction ?? undefined}
            loadingInitial={loadingInitial}
            loadingImagePreview={loadingImagePreview}
            imagePreview={imagePreview}
            imageFileReference={imageFileReference}
            loadImageDownloadSource={sourceFilePath ? loadImageDownloadSource : undefined}
            mediaSource={mediaSource}
            loadingMediaPreview={loadingMediaPreview}
            mediaPreviewUrl={mediaPreviewUrl}
            onMediaError={handleMediaError}
            onMediaLoadedMetadata={handleMediaLoadedMetadata}
            loadingPdfPreview={loadingPdfPreview}
            pdfViewerSource={pdfViewerSource}
            pdfViewerLabels={pdfViewerLabels}
            loadingOfficePreview={loadingOfficePreview}
            officePreview={officePreview}
            officePreviewKind={officePreviewKind}
            loadingPptxPreview={loadingPptxPreview}
            pptxPreviewData={pptxPreviewData}
            pptxViewerLabels={pptxViewerLabels}
            pptxReferenceSource={
              pptxSource && sourceWorkspacePath
                ? {
                    workspacePath: sourceWorkspacePath,
                    ...(pptxSource.workspaceIdentity
                      ? { workspaceIdentity: pptxSource.workspaceIdentity }
                      : {}),
                    ...(pptxSource.workspaceRemoteSessionId
                      ? { remoteSessionId: pptxSource.workspaceRemoteSessionId }
                      : {}),
                    sourcePath: pptxSource.path,
                    sourceTitle: pptxSource.title,
                  }
                : null
            }
            pptxReferenceNavigation={pptxReferenceNavigation}
            pptxReferenceNavigationReady={
              pptxReferenceNavigation !== null &&
              validatedPptxReferenceNavigationRequestId === pptxReferenceNavigation.requestId
            }
            error={error}
            codePreviewSettings={codePreviewSettings}
            codeTheme={codeTheme}
            resolvedTheme={resolvedTheme}
            theme={theme}
            workspacePath={sourceWorkspacePath}
            onOpenBrowserUrl={onOpenBrowserUrl}
            markdownSelectionTarget={
              markdownSelectionTarget &&
              (source.workspaceIdentity?.trim() || sourceWorkspacePath) ===
                markdownSelectionTarget.workspaceKey
                ? markdownSelectionTarget
                : undefined
            }
            markdownViewMode={markdownViewMode}
            svgViewMode={svgViewMode}
            wrapLongLines={wrapLongLines}
            codeComments={codeComments}
            enableCodeLineSelection={canCreateCodeComment}
            enableCodeGutterUtility={canCreateCodeComment}
            codeCommentLabels={codeCommentLabels}
            onSubmitCodeComment={handleSubmitCodeComment}
            onDeleteCodeComment={handleDeleteCodeComment}
            // PreviewPane 外层只是 flex 壳，真实滚动发生在具体内容组件的 overflow 容器。
            // 折叠侧边面板卸载重内容前必须保存该容器的位置。
            onScroll={handlePreviewContentScroll}
            scrollContainerRef={scrollContainerRef}
            appliedFocusRequestId={appliedFocusRequestId}
            onFocusRequestApplied={onFocusRequestApplied}
          />
        ) : (
          <PreviewPaneDeferredHeavyContent style={deferredBodyStyle} />
        )}
      </div>
    </aside>
  );
}
