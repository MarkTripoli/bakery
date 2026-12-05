import type { Ref } from "react";
import { LAZY_CONTEXT_INPUT_BYTES } from "@bakery/contracts/worker-input-read";
import { useQuery } from "@tanstack/react-query";
import { formatNumber } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import { uploadLimitsQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { chooseFiles } from "../files/choose-files.ts";
import { sizeParts } from "../files/files-state.ts";
import type { Upload, UploadFailure, Uploads } from "../files/uploads.ts";
import { type AttachedFile, MAX_ATTACHMENTS } from "./attachments.ts";

function useSize() {
  const { translate, locale } = useI18n();
  return (bytes: number) => {
    const { value, unit } = sizeParts(bytes);
    return translate(`files.size.${unit}` as never, {
      value: formatNumber(value, locale, {
        maximumFractionDigits: unit === "bytes" ? 0 : 1,
      }),
    });
  };
}

export function AttachmentField(
  { items, uploads, frozen, add, overflowed, error, errorRef }: {
    readonly items: readonly Upload[];
    readonly uploads: Uploads;
    readonly frozen: readonly AttachedFile[] | null;
    readonly add: ((files: readonly File[]) => void) | null;
    readonly overflowed: boolean;
    readonly error: string | undefined;
    readonly errorRef: Ref<HTMLDivElement>;
  },
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const size = useSize();
  const limits = useQuery({
    ...uploadLimitsQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  const empty = frozen === null ? items.length === 0 : frozen.length === 0;
  return (
    <UI.Stack gap="compact" data-testid="task-attachments">
      <UI.Inline gap="compact">
        <UI.Button
          variant="secondary"
          type="button"
          disabled={add === null || items.length >= MAX_ATTACHMENTS}
          onClick={() => add && chooseFiles({ multiple: true }, add)}
        >
          <UI.IconGlyph name="paperclip" />
          {t("tasks.composer.attach.action")}
        </UI.Button>
      </UI.Inline>
      <UI.Text variant="caption">
        {limits.data === undefined
          ? t("tasks.composer.attach.count", { count: MAX_ATTACHMENTS })
          : t("tasks.composer.attach.help", {
            count: MAX_ATTACHMENTS,
            limit: size(limits.data.maxAttachmentBytes),
            small: size(LAZY_CONTEXT_INPUT_BYTES),
            total: size(limits.data.maxAttachmentsTotalBytes),
          })}
      </UI.Text>
      {overflowed
        ? (
          <UI.Text variant="error" role="alert">
            {t("tasks.composer.attach.full", { count: MAX_ATTACHMENTS })}
          </UI.Text>
        )
        : null}
      {empty ? null : (
        <>
          <UI.Stack
            gap="none"
            role="list"
            aria-label={t("tasks.composer.attach.list")}
          >
            {frozen === null
              ? items.map((item) => (
                <div key={item.key} role="listitem" data-upload={item.name}>
                  <AttachmentRow item={item} uploads={uploads} />
                </div>
              ))
              : frozen.map((file) => (
                <div key={file.blobId} role="listitem" data-upload={file.name}>
                  <UI.StackedRow
                    title={file.name}
                    titleLines="wrap"
                    status={<AttachedBadge />}
                  />
                </div>
              ))}
          </UI.Stack>
          <UI.Text variant="muted">{t("tasks.composer.attach.saved")}</UI.Text>
        </>
      )}
      {error === undefined
        ? null
        : (
          <div ref={errorRef} role="alert" tabIndex={-1}>
            <UI.Text variant="error">{error}</UI.Text>
          </div>
        )}
    </UI.Stack>
  );
}

function AttachedBadge() {
  const { translate: t } = useI18n();
  return (
    <UI.Badge tone="success">{t("tasks.composer.attach.attached")}</UI.Badge>
  );
}

function AttachmentRow(
  { item, uploads }: { readonly item: Upload; readonly uploads: Uploads },
) {
  const { translate: t, locale } = useI18n();
  const size = useSize();
  const { state } = item;
  const percent = formatNumber(
    item.size === 0 ? 0 : Math.floor((item.sent / item.size) * 100) / 100,
    locale,
    { style: "percent" },
  );
  const failureText = (failure: UploadFailure) => {
    if (failure.reason === "tooLarge" || failure.reason === "overTotal") {
      return t(
        failure.reason === "tooLarge"
          ? "tasks.composer.attach.tooLarge"
          : "files.upload.overTotal",
        {
          limit: size(failure.limitBytes),
          small: size(LAZY_CONTEXT_INPUT_BYTES),
        },
      );
    }
    if (failure.reason === "quota") {
      return t(`files.upload.quota.${failure.full}`);
    }
    return t(`files.upload.${failure.reason}`);
  };
  const sending = state.step === "sending" || state.step === "paused";
  return (
    <UI.StackedRow
      title={item.name}
      titleLines="wrap"
      status={state.step === "uploaded"
        ? <AttachedBadge />
        : sending
        ? <UI.Text variant="caption">{percent}</UI.Text>
        : undefined}
    >
      <UI.Text variant="caption">{size(item.size)}</UI.Text>
      {sending
        ? (
          <UI.UsageMeter
            reading="progress"
            label={t("files.upload.progress", { name: item.name })}
            limit={Math.max(item.size, 1)}
            value={item.sent}
            valueText={percent}
            state="ok"
          />
        )
        : null}
      {state.step === "paused"
        ? (
          <UI.Text variant="muted" role="status">
            {t("files.upload.paused")}
          </UI.Text>
        )
        : state.step === "failed"
        ? (
          <UI.Text variant="error" role="alert">
            {failureText(state.failure)}
          </UI.Text>
        )
        : null}
      <UI.Inline gap="compact">
        {state.step === "failed" && state.failure.reason !== "tooLarge"
          ? (
            <UI.Button
              variant="secondary"
              type="button"
              aria-label={t("files.upload.retryNamed", { name: item.name })}
              onClick={() => uploads.retry(item.key)}
            >
              {t("files.upload.retry")}
            </UI.Button>
          )
          : null}
        <UI.Button
          variant="quiet"
          type="button"
          aria-label={t("files.upload.removeNamed", { name: item.name })}
          onClick={() => uploads.cancel(item.key)}
        >
          {t("files.upload.remove")}
        </UI.Button>
      </UI.Inline>
    </UI.StackedRow>
  );
}
