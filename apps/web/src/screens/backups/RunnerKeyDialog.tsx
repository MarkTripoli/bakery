import { useId, useState } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { DataText } from "@/components/page-layout";
import { CopyValueButton } from "../../pages/CopyValueButton.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export type RunnerKeyView = {
  readonly phase: "idle" | "issuing" | "shown" | "failed";
  readonly credential: string | null;
};

export type RunnerKeyDialogProps = {
  readonly runnerKey: RunnerKeyView;
  readonly onDone: () => void;
};

export function RunnerKeyDialog(props: RunnerKeyDialogProps) {
  const { phase } = props.runnerKey;
  if (phase !== "shown" && phase !== "issuing") return null;
  return <KeyDialogBody {...props} />;
}

function KeyDialogBody(props: RunnerKeyDialogProps) {
  const { translate } = useI18n();
  const copiedId = useId();
  const [copied, setCopied] = useState(false);
  const [tickMissing, setTickMissing] = useState(false);
  const { runnerKey } = props;
  const credential = runnerKey.credential;
  const close = () => {
    if (credential === null) return;
    if (copied) props.onDone();
    else setTickMissing(true);
  };
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) close();
      }}
      open
    >
      <DialogContent
        aria-busy={runnerKey.phase === "issuing" || undefined}
        aria-describedby={undefined}
        data-dialog="runner-key"
        showCloseButton={false}
      >
        <DialogHeader className="flex-row items-center justify-between gap-4">
          <DialogTitle>
            {translate("installation.backups.key.title")}
          </DialogTitle>
          <Button
            aria-label={translate("installation.backups.key.dismiss")}
            data-action="key-dismiss"
            disabled={credential === null}
            onClick={close}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          {credential === null ? <Skeleton className="h-9 w-full" /> : (
            <>
              <DataText data-value="runner-key">{credential}</DataText>
              <CopyValueButton
                label={translate("installation.backups.key.copyLabel")}
                value={credential}
              />
              <p className="text-sm font-medium">
                {translate("installation.backups.key.warning")}
              </p>
              <div className="flex items-center gap-2">
                <Checkbox
                  aria-invalid={tickMissing && !copied ? true : undefined}
                  checked={copied}
                  data-field="key-copied"
                  id={copiedId}
                  onCheckedChange={(next) => setCopied(next === true)}
                />
                <Label htmlFor={copiedId}>
                  {translate("installation.backups.key.confirm")}
                </Label>
              </div>
              {tickMissing && !copied
                ? (
                  <p
                    className="text-sm text-destructive"
                    data-error="key-copied"
                    role="alert"
                  >
                    {translate("installation.backups.key.tick")}
                  </p>
                )
                : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  data-action="key-done"
                  onClick={close}
                  type="button"
                >
                  {translate("installation.backups.key.done")}
                </Button>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
