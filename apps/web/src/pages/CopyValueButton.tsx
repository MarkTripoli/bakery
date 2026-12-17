import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function CopyValueButton(
  { label, value }: Readonly<{
    label: string;
    value: string;
  }>,
) {
  const { translate } = useI18n();
  const [result, setResult] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (result !== "copied") return;
    const timer = globalThis.setTimeout(() => setResult("idle"), 2500);
    return () => globalThis.clearTimeout(timer);
  }, [result]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          aria-label={label}
          className="pointer-coarse:h-11"
          type="button"
          variant="outline"
          onClick={() => void copy()}
        >
          {translate(
            result === "copied" ? "settings.copy.copied" : "settings.copy.copy",
          )}
        </Button>
      </div>
      <div className="flex flex-col gap-2" role="status">
        {result === "failed"
          ? (
            <p className="text-sm text-muted-foreground">
              {translate("settings.copy.failed")}
            </p>
          )
          : null}
        {result === "copied"
          ? <div className="sr-only">{translate("settings.copy.copied")}</div>
          : null}
      </div>
    </div>
  );
}
