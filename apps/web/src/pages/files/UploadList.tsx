import { LAZY_CONTEXT_INPUT_BYTES } from "@bakery/contracts/worker-input-read";
import { formatNumber } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { sizeParts } from "./files-state.ts";
import {
  canRetry,
  type Upload,
  type UploadFailure,
  type Uploads,
} from "./uploads.ts";

export function UploadList(
  { items, uploads }: {
    readonly items: readonly Upload[];
    readonly uploads: Uploads;
  },
) {
  const { translate } = useI18n();
  if (items.length === 0) return null;
  return (
    <UI.Stack
      gap="none"
      role="list"
      aria-label={translate("files.upload.list")}
      data-testid="file-uploads"
    >
      {items.map((item) => (
        <div key={item.key} role="listitem" data-upload={item.name}>
          <UploadRow item={item} uploads={uploads} />
        </div>
      ))}
    </UI.Stack>
  );
}

function UploadRow(
  { item, uploads }: { readonly item: Upload; readonly uploads: Uploads },
) {
  const { translate, locale } = useI18n();
  const { state } = item;
  const percent = formatNumber(
    item.size === 0 ? 0 : Math.floor((item.sent / item.size) * 100) / 100,
    locale,
    { style: "percent" },
  );
  const size = (bytes: number) => {
    const { value, unit } = sizeParts(bytes);
    return translate(`files.size.${unit}` as never, {
      value: formatNumber(value, locale, {
        maximumFractionDigits: unit === "bytes" ? 0 : 1,
      }),
    });
  };
  const failureText = (failure: UploadFailure) => {
    if (failure.reason === "tooLarge" || failure.reason === "overTotal") {
      return translate(`files.upload.${failure.reason}`, {
        limit: size(failure.limitBytes),
        small: size(LAZY_CONTEXT_INPUT_BYTES),
      });
    }
    if (failure.reason === "quota") {
      return translate(`files.upload.quota.${failure.full}`);
    }
    return translate(`files.upload.${failure.reason}`);
  };
  const dismiss = (label: "cancel" | "remove") => (
    <UI.Button
      variant="quiet"
      aria-label={translate(`files.upload.${label}Named`, { name: item.name })}
      onClick={() => uploads.cancel(item.key)}
    >
      {translate(`files.upload.${label}`)}
    </UI.Button>
  );
  const progress = (
    <UI.UsageMeter
      reading="progress"
      label={translate("files.upload.progress", { name: item.name })}
      limit={Math.max(item.size, 1)}
      value={item.sent}
      valueText={percent}
      state="ok"
    />
  );
  return (
    <UI.StackedRow
      title={item.name}
      titleLines="wrap"
      status={state.step === "saved"
        ? <UI.Badge tone="success">{translate("files.upload.saved")}</UI.Badge>
        : state.step === "sending" || state.step === "paused"
        ? <UI.Text variant="caption">{percent}</UI.Text>
        : undefined}
    >
      {state.step === "sending"
        ? (
          <>
            {progress}
            <UI.Inline gap="compact">{dismiss("cancel")}</UI.Inline>
          </>
        )
        : state.step === "paused"
        ? (
          <>
            {progress}
            <UI.Text variant="muted" role="status">
              {translate("files.upload.paused")}
            </UI.Text>
            <UI.Inline gap="compact">{dismiss("cancel")}</UI.Inline>
          </>
        )
        : state.step === "nameTaken"
        ? (
          <>
            <UI.Text role="status">
              {translate("files.upload.taken")}
            </UI.Text>
            <UI.Inline gap="compact">
              {state.taken.kind === "file"
                ? (
                  <UI.Button
                    variant="primary"
                    onClick={() => uploads.choose(item.key, "nextVersion")}
                  >
                    {translate("files.upload.asVersion", {
                      number: state.taken.nextRevision,
                    })}
                  </UI.Button>
                )
                : null}
              <UI.Button
                variant="secondary"
                onClick={() => uploads.choose(item.key, "keepBoth")}
              >
                {translate("files.upload.keepBoth")}
              </UI.Button>
              {dismiss("cancel")}
            </UI.Inline>
          </>
        )
        : state.step === "failed"
        ? (
          <>
            <UI.Text variant="error" role="alert">
              {failureText(state.failure)}
            </UI.Text>
            <UI.Inline gap="compact">
              {!canRetry(state.failure) ? null : (
                <UI.Button
                  variant="secondary"
                  aria-label={translate("files.upload.retryNamed", {
                    name: item.name,
                  })}
                  onClick={() => uploads.retry(item.key)}
                >
                  {translate("files.upload.retry")}
                </UI.Button>
              )}
              {dismiss("remove")}
            </UI.Inline>
          </>
        )
        : null}
    </UI.StackedRow>
  );
}
