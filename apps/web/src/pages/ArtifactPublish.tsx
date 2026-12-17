import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
/** Agent suggestions still waiting (they stay in the draft); null when the list could not be read. */
import { cn } from "@/lib/utils";
import { useBakeryApi } from "../api/context.tsx";
import type { DraftPublicationResponse } from "../api/client.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  lookForPublication,
  publishCheckpoint,
  type PublishDeps,
} from "../collaboration/publish-flow.ts";
import { invalidateArtifactQueries } from "./artifact-live.ts";
import { LoadingArea, useOffline } from "../shell/offline-read.tsx";

type Previewed = Readonly<{
  checkpointId: string;
  textDigest: string;
  waiting: number | null;
}>;

type Dialog =
  | Readonly<{ step: "closed" }>
  | Readonly<{ step: "reading" }>
  | Readonly<{ step: "read-failed" }>
  | Readonly<{ step: "ready"; previewed: Previewed; moved: boolean }>
  | Readonly<{ step: "publishing"; previewed: Previewed }>;

type Result =
  | null
  | Readonly<{ kind: "published"; publication: DraftPublicationResponse }>
  | Readonly<{ kind: "unknown"; checkpointId: string; looking: boolean }>
  | Readonly<{ kind: "not-published" }>
  | Readonly<{ kind: "forbidden" }>;

export type ArtifactNoticeTone =
  | "information"
  | "success"
  | "warning"
  | "error";

const NOTICE_ICONS = {
  /** The number this publication will have. */
  information: InfoIcon,
  /** Told the version this person published, so it is not announced twice. */
  success: CircleCheckIcon,
  /** Leaves the editor for the version page. */
  warning: TriangleAlertIcon,
  error: TriangleAlertIcon,
  /** Everything this person typed has been acknowledged. */
} as const;

export function ArtifactNotice(
  {
    action,
    actionAtEnd = false,
    children,
    "data-testid": testId,
    onDismiss,
    tone,
  }: Readonly<{
    action?: ReactNode;
    "data-testid"?: string;
    actionAtEnd?: boolean;
    children: ReactNode;
    onDismiss?: () => void;
    tone: ArtifactNoticeTone;
  }>,
) {
  const { translate: t } = useI18n();
  const Icon = NOTICE_ICONS[tone];
  return (
    <Alert
      className={cn(onDismiss ? "pr-12" : null)}
      data-testid={testId}
      data-variant={tone}
      role={tone === "error" ? "alert" : "status"}
      variant={tone === "error" ? "destructive" : "default"}
    >
      <Icon aria-hidden="true" />
      <AlertDescription
        className={cn(
          "flex flex-col gap-2",
          actionAtEnd
            ? "sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            : null,
        )}
      >
        <div>{children}</div>
        {action
          ? <div className="flex shrink-0 flex-wrap gap-2">{action}</div>
          : null}
      </AlertDescription>
      {onDismiss
        /** The draft as it stands now and how many suggestions wait. */
        ? (
          <Button
            aria-label={t("core.actions.dismissAlert")}
            className="absolute top-2 right-2"
            onClick={onDismiss}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
          // Publishing does not wait on the suggestions: if they cannot be read the
          // dialog just leaves their line out rather than saying there are none.
        )
        : null}
    </Alert>
  );
}

export function ArtifactAlertDialog(
  {
    aboveSheet = false,
    busy = false,
    cancelAction,
    children,
    confirmAction,
    onOpenChange,
    open,
    title,
  }: Readonly<{
    aboveSheet?: boolean;
    busy?: boolean;
    cancelAction: ReactNode;
    children: ReactNode;
    confirmAction: ReactNode;
    onOpenChange: (open: boolean) => void;
    open: boolean;
    title: ReactNode;
  }>,
) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        aria-busy={busy || undefined}
        aria-describedby={undefined}
        className={cn(
          "max-h-[calc(100dvh-2rem)] overflow-y-auto",
          aboveSheet && "z-60",
        )}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        role="alertdialog"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3 text-sm">{children}</div>
        <DialogFooter>
          {cancelAction}
          {confirmAction}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    // Nothing was published: show the text as it is now, to be pressed again.
  );
}

export function usePublish(
  {
    artifactId,
    canPublish,
    draftId,
    focusEditor,
    nextVersion,
    onPublished,
    onViewVersion,
    revoked,
    saved,
    taskId,
  }: {
    readonly artifactId: string;
    readonly canPublish: boolean;
    readonly draftId: string;
    readonly focusEditor: () => void;
    readonly nextVersion: number;
    readonly onPublished: (versionNumber: number) => void;
    readonly onViewVersion: () => void;
    readonly revoked: boolean;
    readonly saved: boolean;
    readonly taskId: string;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate: t } = useI18n();
  const hintId = useId();
  const [dialog, setDialog] = useState<Dialog>({ step: "closed" });
  const [result, setResult] = useState<Result>(null);
  const organizationId = scope.organizationId;
  // Access removed while the dialog is open: it closes; nothing is published.

  const deps = useMemo<PublishDeps | null>(
    () =>
      organizationId === null ? null : {
        readDraft: () => api.getDraft({ organizationId, draftId }),
        publish: (input) =>
          api.publishDraft({ organizationId, draftId, input }),
        lookup: (checkpointId) =>
          api.getDraftPublication({ organizationId, draftId, checkpointId }),
      },
    [api, draftId, organizationId],
  );

  const read = async (): Promise<Previewed | null> => {
    if (organizationId === null || deps === null) return null;
    const [draft, suggestions] = await Promise.all([
      deps.readDraft(),
      api.listDraftSuggestions({
        organizationId,
        draftId,
        state: "waiting",
        limit: 100,
      }),
    ]);
    if (!draft.ok) return null;
    return {
      checkpointId: draft.data.checkpointId,
      textDigest: draft.data.textDigest,
      waiting: suggestions.ok ? suggestions.data.items.length : null,
    };
  };

  const offline = useOffline();
  const reading = dialog.step === "reading";
  useEffect(() => {
    if (!reading || offline) return;
    let current = true;
    void read().then((previewed) => {
      if (!current) return;
      setDialog(
        previewed
          ? { step: "ready", previewed, moved: false }
          : { step: "read-failed" },
      );
    });
    return () => {
      current = false;
    };
  }, [reading, offline]);

  const open = () => {
    setResult(null);
    setDialog({ step: "reading" });
  };

  const finish = (publication: DraftPublicationResponse) => {
    setDialog({ step: "closed" });
    setResult({ kind: "published", publication });
    onPublished(publication.versionNumber);
    void invalidateArtifactQueries(queryClient, scope);
    focusEditor();
  };

  const confirm = async () => {
    if (deps === null || dialog.step !== "ready") return;
    const previewed = dialog.previewed;
    setDialog({ step: "publishing", previewed });
    const outcome = await publishCheckpoint(deps, previewed);
    switch (outcome.kind) {
      case "published":
        return finish(outcome.publication);
      case "moved": {
        const fresh = await read();
        return setDialog(
          fresh
            ? { step: "ready", previewed: fresh, moved: true }
            : { step: "read-failed" },
        );
      }
      case "forbidden":
        setDialog({ step: "closed" });
        return setResult({ kind: "forbidden" });
      case "refused":
        setDialog({ step: "closed" });
        return setResult({ kind: "not-published" });
      case "unknown":
        setDialog({ step: "closed" });
        return setResult({
          kind: "unknown",
          checkpointId: outcome.checkpointId,
          looking: false,
        });
    }
  };

  const checkAgain = async () => {
    if (deps === null || result?.kind !== "unknown") return;
    const { checkpointId } = result;
    setResult({ kind: "unknown", checkpointId, looking: true });
    const found = await lookForPublication(deps, checkpointId);
    if (found.kind === "found") return finish(found.publication);
    setResult(
      found.kind === "absent"
        ? { kind: "not-published" }
        : { kind: "unknown", checkpointId, looking: false },
    );
  };

  useEffect(() => {
    if (revoked) {
      setDialog((current) =>
        current.step === "publishing" ? current : { step: "closed" }
      );
    }
  }, [revoked]);

  const control = !canPublish
    ? (
      <p
        className="text-sm text-foreground/70"
        data-testid="artifact-publish-denied"
      >
        {t("artifact.edit.publish.noRight")}
      </p>
    )
    : (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            aria-describedby={saved ? undefined : hintId}
            data-testid="artifact-publish"
            disabled={!saved || revoked || organizationId === null}
            onClick={open}
            variant="default"
          >
            {t("artifact.edit.publish.action")}
          </Button>
        </div>
        {!saved && (
          <p className="text-sm text-foreground/70" id={hintId}>
            {t("artifact.edit.publish.needsSave")}
          </p>
        )}
      </div>
    );

  const busy = dialog.step === "publishing";
  const previewed = dialog.step === "ready" || dialog.step === "publishing"
    ? dialog.previewed
    : null;
  const title = t("artifact.edit.publish.title", { version: nextVersion });

  const notices = (
    <>
      {result?.kind === "published" && (
        <ArtifactNotice
          action={
            <RouterLink
              onClick={onViewVersion}
              params={{ taskId, artifactId }}
              search={{ version: result.publication.artifactVersionId }}
              to="/tasks/$taskId/artifacts/$artifactId"
            >
              {t("artifact.edit.publish.view", {
                version: result.publication.versionNumber,
              })}
            </RouterLink>
          }
          onDismiss={() => setResult(null)}
          tone="success"
        >
          {t("artifact.edit.publish.done", {
            version: result.publication.versionNumber,
          })}
        </ArtifactNotice>
      )}
      {result?.kind === "unknown" && (
        <ArtifactNotice
          action={
            <Button
              disabled={result.looking}
              onClick={() => void checkAgain()}
              variant="outline"
            >
              {t("artifact.edit.publish.checkAgain")}
            </Button>
          }
          tone="error"
        >
          {t("artifact.edit.publish.unknown", { version: nextVersion })}
        </ArtifactNotice>
      )}
      {result?.kind === "not-published" && (
        <ArtifactNotice onDismiss={() => setResult(null)} tone="warning">
          {t("artifact.edit.publish.notPublished", { version: nextVersion })}
        </ArtifactNotice>
      )}
      {result?.kind === "forbidden" && (
        <ArtifactNotice onDismiss={() => setResult(null)} tone="error">
          {t("artifact.edit.publish.noRight")}
        </ArtifactNotice>
      )}
    </>
  );

  const dialogNode = (
    <>
      <ArtifactAlertDialog
        busy={busy}
        cancelAction={
          <Button
            disabled={busy}
            onClick={() => setDialog({ step: "closed" })}
            variant="outline"
          >
            {t("artifact.edit.publish.cancel")}
          </Button>
        }
        confirmAction={
          <Button
            disabled={dialog.step === "reading" ||
              dialog.step === "read-failed" ||
              busy}
            aria-busy={busy || undefined}
            onClick={() => void confirm()}
            variant="default"
          >
            {busy
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {busy
              ? t("artifact.edit.publish.publishing")
              : t("artifact.edit.publish.confirm", { version: nextVersion })}
          </Button>
        }
        onOpenChange={(next) => {
          if (!next && !busy) setDialog({ step: "closed" });
        }}
        open={dialog.step !== "closed"}
        title={title}
      >
        <div className="flex flex-col gap-4">
          {dialog.step === "reading" && (
            <LoadingArea>
              <div
                aria-busy="true"
                aria-label={t("artifact.edit.publish.reading")}
                className="flex flex-col gap-2"
              >
                <Skeleton className="motion-reduce:animate-none h-4 w-full" />
                <Skeleton className="motion-reduce:animate-none h-4 w-3/4" />
              </div>
            </LoadingArea>
          )}
          {dialog.step === "read-failed" && (
            <ArtifactNotice
              action={
                <Button onClick={open} variant="outline">
                  {t("artifact.edit.retry")}
                </Button>
              }
              tone="error"
            >
              {t("artifact.edit.publish.readFailed")}
            </ArtifactNotice>
          )}
          {previewed !== null && (
            <>
              <p>
                {t("artifact.edit.publish.body", { version: nextVersion })}
              </p>
              {previewed.waiting !== null && previewed.waiting > 0 && (
                <ArtifactNotice tone="warning">
                  {t(
                    previewed.waiting === 1
                      ? "artifact.edit.publish.waitingOne"
                      : "artifact.edit.publish.waiting",
                    { count: previewed.waiting, version: nextVersion },
                  )}
                </ArtifactNotice>
              )}
              {nextVersion > 1 && (
                <p className="text-sm text-foreground/70">
                  {t("artifact.edit.publish.kept", {
                    version: nextVersion - 1,
                  })}
                </p>
              )}
              {dialog.step === "ready" && dialog.moved && (
                <ArtifactNotice tone="warning">
                  {t("artifact.edit.publish.moved")}
                </ArtifactNotice>
              )}
            </>
          )}
        </div>
      </ArtifactAlertDialog>
    </>
  );

  return { control, dialog: dialogNode, notices };
}
