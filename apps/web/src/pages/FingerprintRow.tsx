import { useEffect, useState } from "react";
import { HelpTip } from "@/components/help-tip";
import { DataText } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { useI18n } from "../i18n/I18nProvider.tsx";
const SHOWN = 12;
export function FingerprintRow(
  {
    fingerprint,
    helpText,
    inset,
    label,
    display,
    testId,
    noHelp,
    copyFailedText,
    note,
  }: Readonly<{
    fingerprint: string;
    helpText?: string;
    inset?: "page";
    label?: string;
    display?: string;
    testId?: string;
    noHelp?: boolean;
    copyFailedText?: string;
    note?: string;
  }>,
) {
  const { translate: t } = useI18n();
  const [result, setResult] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (result !== "copied") return;
    const timer = globalThis.setTimeout(() => setResult("idle"), 2500);
    return () => globalThis.clearTimeout(timer);
  }, [result]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fingerprint);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  };
  return (
    <DescriptionList data-testid={testId ?? "fingerprint-row"} inset={inset}>
      <DescriptionItem
        action={
          <div className="flex flex-wrap items-center gap-2">
            {result === "failed" ? null : (
              <DataText>
                {display ?? fingerprint.slice(0, SHOWN)}
              </DataText>
            )}
            <Button
              onClick={() => void copy()}
              type="button"
              variant="outline"
            >
              {t(
                result === "copied"
                  ? "tasks.fingerprint.copied"
                  : "tasks.fingerprint.copy",
              )}
            </Button>
          </div>
        }
        description={result === "failed"
          ? (
            <span className="flex flex-col gap-1">
              <span role="alert" className="text-destructive">
                {copyFailedText ?? t("tasks.fingerprint.copyFailed")}
              </span>
              <DataText data-testid="fingerprint-full">
                {fingerprint}
              </DataText>
            </span>
          )
          : note}
        title={
          <>
            <div className="sr-only" role="status">
              {result === "copied" ? t("tasks.fingerprint.copied") : ""}
            </div>
            {label ?? t("tasks.fingerprint.label")}
            {noHelp ? null : (
              <HelpTip label={t("tasks.fingerprint.helpLabel")}>
                {helpText ?? t("tasks.fingerprint.help")}
              </HelpTip>
            )}
          </>
        }
      />
    </DescriptionList>
  );
}
