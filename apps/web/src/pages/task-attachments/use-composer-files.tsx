import { useEffect, useState } from "react";
import { LAZY_CONTEXT_INPUT_BYTES } from "@bakery/contracts/worker-input-read";
import { formatNumber } from "@bakery/i18n";
import { Progress } from "@/components/ui/progress";
import type { TaskComposerFile } from "@/components/new-task/composer-types";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { sizeParts } from "../files/files-state.ts";
import type { Upload, UploadFailure, Uploads } from "../files/uploads.ts";
import type { AttachedFile } from "./attachments.ts";

function usePreviews(
  items: readonly Upload[],
  uploads: Uploads,
): ReadonlyMap<string, string> {
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const keys = items.map((item) => item.key).join();
  useEffect(() => {
    const made = new Map<string, string>();
    for (const { key } of uploads.snapshot()) {
      const file = uploads.fileOf(key);
      if (file?.type.startsWith("image/")) {
        made.set(key, URL.createObjectURL(file));
      }
    }
    setPreviews(made);
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, [keys, uploads]);
  return previews;
}

export function useComposerFiles(
  items: readonly Upload[],
  uploads: Uploads,
  frozen: readonly AttachedFile[] | null,
): readonly TaskComposerFile[] {
  const { translate: t, locale } = useI18n();
  const previews = usePreviews(items, uploads);
  const size = (bytes: number) => {
    const { value, unit } = sizeParts(bytes);
    return t(`files.size.${unit}` as never, {
      value: formatNumber(value, locale, {
        maximumFractionDigits: unit === "bytes" ? 0 : 1,
      }),
    });
  };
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
  if (frozen !== null) {
    return frozen.map((file) => ({
      key: file.blobId,
      name: file.name,
      detail: t("tasks.composer.attach.attached"),
      removeLabel: t("files.upload.removeNamed", { name: file.name }),
    }));
  }
  return items.map((item) => {
    const { state } = item;
    const sending = state.step === "sending" || state.step === "paused";
    const percent = formatNumber(
      item.size === 0 ? 0 : Math.floor((item.sent / item.size) * 100) / 100,
      locale,
      { style: "percent" },
    );
    return {
      key: item.key,
      name: item.name,
      detail: size(item.size),
      preview: previews.get(item.key),
      status: state.step === "uploaded"
        ? t("tasks.composer.attach.attached")
        : state.step === "paused"
        ? t("files.upload.paused")
        : sending
        ? percent
        : undefined,
      progress: sending
        ? (
          <Progress
            aria-label={t("files.upload.progress", { name: item.name })}
            aria-valuetext={percent}
            value={item.size === 0
              ? 0
              : Math.min(100, (item.sent / item.size) * 100)}
          />
        )
        : undefined,
      problem: state.step === "failed" ? failureText(state.failure) : undefined,
      removeLabel: t("files.upload.removeNamed", { name: item.name }),
      onRemove: () => uploads.cancel(item.key),
      retryLabel: t("files.upload.retryNamed", { name: item.name }),
      onRetry: state.step === "failed" && state.failure.reason !== "tooLarge"
        ? () => uploads.retry(item.key)
        : undefined,
    };
  });
}
