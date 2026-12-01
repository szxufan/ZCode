import { useState } from "react";

import { Input } from "@/components/ui/input.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

// 被控端桌面互控 pairing secret：只在本机 UI 展示与复制，不进二维码/日志/设置。
// 桌面控制端通过带外渠道粘贴此值，才能向被控端证明 terminal 归属。

export function PairingSecretSection({
  pairingSecret,
  requirePairingProof,
}: {
  pairingSecret: string | null;
  requirePairingProof: boolean;
}) {
  const { intl } = useZCodeIntl();
  const [copyNotice, setCopyNotice] = useState<string | null>(null);

  return (
    <section className="flex flex-col gap-3" data-testid="relay-v3-pairing-secret-section">
      <h3 className="text-ui-lg font-semibold text-foreground">
        {intl.formatMessage({ id: "settings.remoteControl.pairing.title" })}
      </h3>
      {!requirePairingProof ? (
        <p className="text-ui-sm text-destructive" data-testid="relay-v3-pairing-warning">
          {intl.formatMessage({ id: "settings.remoteControl.pairing.insecureWarning" })}
        </p>
      ) : null}
      {pairingSecret ? (
        <>
          <Input
            size="lg"
            readOnly
            value={pairingSecret}
            aria-label={intl.formatMessage({ id: "settings.remoteControl.pairing.secret" })}
            data-testid="relay-v3-pairing-secret"
            className="font-mono"
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="relay-v3-copy-pairing-secret"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(pairingSecret);
                  setCopyNotice(
                    intl.formatMessage({ id: "settings.remoteControl.pairing.copied" }),
                  );
                } catch (error) {
                  logger.warn("relay-v3 copy pairing secret failed", { error });
                  setCopyNotice(
                    intl.formatMessage({ id: "settings.remoteControl.pairing.copyFailed" }),
                  );
                }
              }}
            >
              {intl.formatMessage({ id: "settings.remoteControl.pairing.copy" })}
            </Button>
            {copyNotice ? (
              <span
                className="text-ui-xs text-foreground-subtle"
                data-testid="relay-v3-pairing-copy-notice"
              >
                {copyNotice}
              </span>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-ui-sm text-foreground-subtle" data-testid="relay-v3-pairing-hint">
          {intl.formatMessage({ id: "settings.remoteControl.pairing.hint" })}
        </p>
      )}
    </section>
  );
}
