import { LAZY_CONTEXT_INPUT_BYTES } from "@bakery/contracts/worker-input-read";
import { formatNumber } from "@bakery/i18n";
import { Badge } from "../../components/ui/badge.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Progress } from "../../components/ui/progress.tsx";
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
    <div
      className="flex flex-col"
      role="list"
      aria-label={translate("files.upload.list")}
      data-testid="file-uploads"
    >
      {items.map((item) => (
        <div key={item.key} role="listitem" data-upload={item.name}>
          <UploadRow item={item} uploads={uploads} />
        </div>
      ))}
    </div>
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
    <Button
      variant="ghost"
      className="pointer-coarse:h-11"
      aria-label={translate(`files.upload.${label}Named`, { name: item.name })}
      onClick={() => uploads.cancel(item.key)}
    >
      {translate(`files.upload.${label}`)}
    </Button>
  );
  const progress = (
    <Progress
      aria-label={translate("files.upload.progress", { name: item.name })}
      value={item.size === 0 ? 0 : Math.min(100, (item.sent / item.size) * 100)}
      max={100}
      getValueLabel={() => percent}
    />
  );
  return (
    <article
      data-slot="stacked-row"
      className="flex flex-col gap-2 border-b border-border py-3"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 break-words text-sm font-medium">
          {item.name}
        </span>
        {state.step === "saved"
          ? <Badge variant="secondary">{translate("files.upload.saved")}</Badge>
          : state.step === "sending" || state.step === "paused"
          ? <span className="text-xs text-muted-foreground">{percent}</span>
          : null}
      </div>
      {state.step === "sending"
        ? (
          <>
            {progress}
            <div className="flex flex-wrap items-center gap-2">
              {dismiss("cancel")}
            </div>
          </>
        )
        : state.step === "paused"
        ? (
          <>
            {progress}
            <p className="text-sm text-muted-foreground" role="status">
              {translate("files.upload.paused")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {dismiss("cancel")}
            </div>
          </>
        )
        : state.step === "nameTaken"
        ? (
          <>
            <p className="text-sm" role="status">
              {translate("files.upload.taken")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {state.taken.kind === "file"
                ? (
                  <Button
                    variant="default"
                    className="pointer-coarse:h-11"
                    onClick={() => uploads.choose(item.key, "nextVersion")}
                  >
                    {translate("files.upload.asVersion", {
                      number: state.taken.nextRevision,
                    })}
                  </Button>
                )
                : null}
              <Button
                variant="outline"
                className="pointer-coarse:h-11"
                onClick={() => uploads.choose(item.key, "keepBoth")}
              >
                {translate("files.upload.keepBoth")}
              </Button>
              {dismiss("cancel")}
            </div>
          </>
        )
        : state.step === "failed"
        ? (
          <>
            <p className="text-sm text-destructive" role="alert">
              {failureText(state.failure)}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {!canRetry(state.failure) ? null : (
                <Button
                  variant="outline"
                  className="pointer-coarse:h-11"
                  aria-label={translate("files.upload.retryNamed", {
                    name: item.name,
                  })}
                  onClick={() => uploads.retry(item.key)}
                >
                  {translate("files.upload.retry")}
                </Button>
              )}
              {dismiss("remove")}
            </div>
          </>
        )
        : null}
    </article>
  );
}
