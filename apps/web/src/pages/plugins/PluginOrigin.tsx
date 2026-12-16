import { useId, useState } from "react";
import { CheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DataText } from "@/components/page-layout";
import {
  EVIDENCE_VALUE_LIMIT,
  type EvidenceRow,
  evidenceRows,
  type PluginVersion,
  shortFingerprint,
} from "../../app/plugins.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

function CheckedLine({ children }: { readonly children: string }) {
  return (
    <div
      data-testid="origin-checked-line"
      className="flex items-start gap-2 text-sm"
    >
      <CheckIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-success"
      />
      <span>{children}</span>
    </div>
  );
}

function StatedRow({ row }: { readonly row: EvidenceRow }) {
  const { translate } = useI18n();
  const [all, setAll] = useState(false);
  const long = row.value.length > EVIDENCE_VALUE_LIMIT;
  const shown = long && !all
    ? `${row.value.slice(0, EVIDENCE_VALUE_LIMIT)}…`
    : row.value;
  return (
    <div className="flex flex-col gap-2" data-testid="stated-row">
      <div className="flex flex-col">
        <span className="text-sm text-muted-foreground">{row.name}</span>
        <DataText>{shown}</DataText>
      </div>
      {long
        ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              className="pointer-coarse:h-11"
              onClick={() => setAll((previous) => !previous)}
            >
              {all
                ? translate("settings.plugins.origin.showLess")
                : translate("settings.plugins.origin.showAll")}
            </Button>
          </div>
        )
        : null}
    </div>
  );
}

function StatedPart(
  { title, rows, empty }: {
    readonly title: string;
    readonly rows: readonly EvidenceRow[];
    readonly empty: string;
  },
) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{title}</p>
      {rows.length === 0
        ? <p className="text-sm text-muted-foreground">{empty}</p>
        : rows.map((row) => <StatedRow key={row.name} row={row} />)}
    </div>
  );
}

export function OriginDialog(
  { version, installedOn, onClose }: {
    readonly version: PluginVersion;
    readonly installedOn: boolean;
    readonly onClose: () => void;
  },
) {
  const { translate } = useI18n();
  const statedHeadingId = useId();
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        data-testid="plugin-origin"
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            {translate("settings.plugins.origin.title", {
              version: version.versionName,
            })}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2" data-testid="origin-checked">
          <h3 className="text-sm font-semibold">
            {translate("settings.plugins.origin.checkedHeading")}
          </h3>
          <div className="flex flex-col gap-2">
            <CheckedLine>
              {translate("settings.plugins.origin.matched", {
                fingerprint: shortFingerprint(version.bundleDigest),
              })}
            </CheckedLine>
            {installedOn
              ? (
                <CheckedLine>
                  {translate("settings.plugins.origin.works")}
                </CheckedLine>
              )
              : null}
          </div>
        </div>
        <div className="flex flex-col gap-2" data-testid="origin-stated">
          <h3 className="text-sm font-semibold" id={statedHeadingId}>
            {translate("settings.plugins.origin.statedHeading")}
          </h3>
          <div
            role="group"
            aria-labelledby={statedHeadingId}
            className="flex flex-col gap-4 rounded-lg border bg-muted/40 p-4"
          >
            <p className="text-sm text-muted-foreground">
              {translate("settings.plugins.origin.statedCaption")}
            </p>
            <StatedPart
              title={translate("settings.plugins.origin.source")}
              rows={evidenceRows(version.sourceEvidence)}
              empty={translate("settings.plugins.origin.noSource")}
            />
            <StatedPart
              title={translate("settings.plugins.origin.build")}
              rows={evidenceRows(version.buildEvidence)}
              empty={translate("settings.plugins.origin.noBuild")}
            />
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={onClose}
          >
            {translate("settings.plugins.origin.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
