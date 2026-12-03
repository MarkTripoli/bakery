import * as UI from "@bakery/ui";
import { formatDate, formatNumber } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { SandboxRunLine } from "./sandbox-display.ts";

export function SandboxRunLineView(
  { line, onTryAgain, retrying = false }: {
    readonly line: SandboxRunLine;
    readonly onTryAgain?: () => void;
    readonly retrying?: boolean;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  if (line.kind === "running") {
    return (
      <UI.Text variant="muted">
        {translate(line.key, {
          provider: line.provider,
          time: formatDate(new Date(line.deadlineAt), locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone,
          }),
          cost: formatNumber(line.spendCapUsdCents / 100, locale, {
            style: "currency",
            currency: "USD",
          }),
        })}
      </UI.Text>
    );
  }
  if (line.kind === "stopped") {
    return (
      <UI.Text>{translate(line.key, { provider: line.provider })}</UI.Text>
    );
  }
  return (
    <UI.InlineNotice
      action={onTryAgain === undefined ? undefined : (
        <UI.Button
          loading={retrying}
          onClick={onTryAgain}
          type="button"
          variant="secondary"
        >
          {translate("installation.sandbox.run.tryAgain")}
        </UI.Button>
      )}
      tone="error"
    >
      {translate(line.key, { provider: line.provider, reason: line.reason })}
    </UI.InlineNotice>
  );
}
