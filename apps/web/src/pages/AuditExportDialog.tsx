import { useState } from "react";
import { AppDialog } from "@/components/app-dialog";
import { LoadingButton } from "@/components/loading-button";
import { Notice } from "@/components/page-layout";
import { SelectField } from "@/components/select-field";
import { Button } from "@/components/ui/button";
import type { MessageKey } from "@bakery/i18n";
import { useBakeryApi } from "../api/context.tsx";
import { useSingleFlightSubmit } from "../app/auth-form.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";

const RANGES = [7, 30, 90, 365] as const;
const RANGE_KEYS: Readonly<Record<(typeof RANGES)[number], MessageKey>> = {
  7: "settings.audit.since.7",
  30: "settings.audit.since.30",
  90: "settings.audit.since.90",
  365: "settings.audit.since.365",
};

/** Audit export trigger and dialog (JSON Lines download). */
export function AuditExportDialog({ organizationId }: {
  readonly organizationId: string;
}) {
  const api = useBakeryApi();
  const { translate } = useI18n();
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [exportNotice, setExportNotice] = useState<MessageKey | null>(null);
  const [exporting, runExport] = useSingleFlightSubmit(async () => {
    setExportNotice(null);
    const now = Date.now();
    const result = await api.auditEvents.export({
      organizationId,
      query: {
        since: new Date(now - range * 86_400_000).toISOString(),
        until: new Date(now).toISOString(),
      },
    });
    if (!result.ok) {
      setExportNotice("settings.audit.export.error");
      return;
    }
    const url = URL.createObjectURL(
      new Blob([result.data.content], { type: result.data.contentType }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = result.data.filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (result.data.truncated) {
      setExportNotice("settings.audit.export.truncated");
      return;
    }
    setOpen(false);
  });

  return (
    <div>
      <Button
        type="button"
        variant="secondary"
        onClick={() => setOpen(true)}
      >
        {translate("settings.audit.export.action")}
      </Button>
      <AppDialog
        busy={exporting}
        dismissDisabled={exporting}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              {translate("settings.audit.export.cancel")}
            </Button>
            <LoadingButton
              type="button"
              loading={exporting}
              onClick={() => void runExport()}
            >
              {translate("settings.audit.export.download")}
            </LoadingButton>
          </>
        }
        onOpenChange={setOpen}
        open={open}
        title={translate("settings.audit.export.title")}
      >
        <p className="text-sm text-muted-foreground">
          {translate("settings.audit.export.description")}
        </p>
        <SelectField
          label={translate("settings.audit.export.range")}
          value={String(range)}
          onChange={(event) =>
            setRange(Number(event.target.value) as (typeof RANGES)[number])}
          options={RANGES.map((value) => ({
            value: String(value),
            label: translate(RANGE_KEYS[value]),
          }))}
        />
        <p className="text-sm">
          {translate("settings.audit.export.format")}
          {": "}
          {translate("settings.audit.export.format.value")}
        </p>
        {exportNotice
          ? (
            <Notice tone="error">
              {translate(exportNotice)}
            </Notice>
          )
          : null}
      </AppDialog>
    </div>
  );
}
