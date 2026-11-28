import { useEffect, useState } from "react";
import QRCode from "qrcode";

import { Input } from "@/components/ui/input.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

// 被控端二维码与可复制链接（§5.3）：不能扫码时可直接打开或手动复制链接。

export function QrSection({ qrUrl }: { qrUrl: string | null }) {
  const { intl } = useZCodeIntl();
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);

  useEffect(() => {
    // 链接变化后旧复制结果不再可信；避免用户误以为复制的是新地址。
    setCopyNotice(null);
    if (!qrUrl) {
      setDataUrl(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(qrUrl, { width: 240, margin: 1 })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch((error) => logger.warn("relay-v3 qr render failed", { error }));
    return () => {
      cancelled = true;
    };
  }, [qrUrl]);

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-ui-lg font-semibold text-foreground">
        {intl.formatMessage({ id: "settings.remoteControl.qr.title" })}
      </h3>
      {dataUrl && qrUrl ? (
        <>
          <img
            src={dataUrl}
            alt={intl.formatMessage({ id: "settings.remoteControl.qr.alt" })}
            className="size-60 rounded-lg border border-border bg-white p-2"
            data-testid="relay-v3-qr"
          />
          <Input
            size="lg"
            readOnly
            value={qrUrl}
            aria-label={intl.formatMessage({ id: "settings.remoteControl.qr.link" })}
            data-testid="relay-v3-qr-url"
            className="font-mono"
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="relay-v3-copy-qr"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(qrUrl);
                  setCopyNotice(intl.formatMessage({ id: "settings.remoteControl.qr.copied" }));
                } catch (error) {
                  logger.warn("relay-v3 copy qr url failed", { error });
                  setCopyNotice(intl.formatMessage({ id: "settings.remoteControl.qr.copyFailed" }));
                }
              }}
            >
              {intl.formatMessage({ id: "settings.remoteControl.qr.copy" })}
            </Button>
            <a
              href={qrUrl}
              target="_blank"
              rel="noreferrer"
              className="text-ui-sm text-foreground-subtle underline"
              data-testid="relay-v3-qr-open"
            >
              {intl.formatMessage({ id: "settings.remoteControl.qr.open" })}
            </a>
            {copyNotice ? (
              <span
                className="text-ui-xs text-foreground-subtle"
                data-testid="relay-v3-qr-copy-notice"
              >
                {copyNotice}
              </span>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-ui-sm text-foreground-subtle" data-testid="relay-v3-qr-hint">
          {intl.formatMessage({ id: "settings.remoteControl.qr.hint" })}
        </p>
      )}
    </section>
  );
}
