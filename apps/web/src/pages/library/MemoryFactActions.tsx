import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppToast } from "@/components/app-toast";
import { fieldDescription, FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ArtifactAlertDialog, ArtifactNotice } from "../ArtifactPublish.tsx";
import type { MemoryEntryResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  artifactVersionsQueryOptions,
  memorySourcesQueryOptions,
} from "../../api/query.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import {
  correctionMissing,
  memoryActions,
  type MemoryRefusal,
  memoryRefusal,
} from "./memory-state.ts";

type Notice = { readonly text: string; readonly undo?: () => void };
type Failure = { readonly refusal: MemoryRefusal; readonly savedOnly: boolean };

export function MemoryFactActions(
  { canManage, entry, phone }: {
    readonly canManage: boolean;
    readonly entry: MemoryEntryResponse;
    readonly phone: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const queryClient = useQueryClient();
  const offline = useConnectivity() === "offline";
  const disconnected = useOffline();
  const organizationId = scope.organizationId as string;
  const actions = memoryActions(entry);
  const latest = useRef(entry);
  latest.current = entry;

  const [correcting, setCorrecting] = useState<"correct" | "approve" | null>(
    null,
  );
  const [draft, setDraft] = useState({ content: "", reason: "", source: "" });
  const [tried, setTried] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const mine = useRef(new Set<string>());
  const seenRevision = useRef(entry.currentRevisionId);
  const [changedByOther, setChangedByOther] = useState(false);
  useEffect(() => {
    if (entry.currentRevisionId === seenRevision.current) return;
    seenRevision.current = entry.currentRevisionId;
    if (
      entry.currentRevisionId !== null &&
      !mine.current.has(entry.currentRevisionId)
    ) setChangedByOther(true);
  }, [entry.currentRevisionId]);
  const intent = useRef<string | null>(null);
  const key = () => (intent.current ??= crypto.randomUUID());
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["protected"] });

  const sources = useQuery({
    ...memorySourcesQueryOptions(api, scope, entry.repositoryId),
    enabled: correcting !== null && Boolean(scope.organizationId),
  });
  const chosenArtifact = (sources.data ?? []).find((artifact) =>
    artifact.currentVersionId !== null &&
    artifact.currentVersionId === draft.source
  );
  const chosenVersions = useQuery({
    ...artifactVersionsQueryOptions(api, scope, chosenArtifact?.id ?? "", {
      limit: 100,
    }),
    enabled: chosenArtifact !== undefined && Boolean(scope.organizationId),
  });
  const chosenRevision = chosenVersions.data?.items.find((version) =>
    version.id === draft.source
  )?.revision;

  const fail = (error: unknown, savedOnly = false) => {
    const refusal = memoryRefusal(error);
    if (refusal !== "offline") intent.current = null;
    setFailure({ refusal, savedOnly });
  };

  const change = async (status: "active" | "retired", done: Notice) => {
    setBusy(true);
    setFailure(null);
    setChangedByOther(false);
    try {
      const result = await api.updateMemory({
        organizationId,
        id: latest.current.id,
        status,
        version: latest.current.version,
        idempotencyKey: key(),
      });
      if (!result.ok) throw result.error;
      if (result.data.currentRevisionId !== null) {
        mine.current.add(result.data.currentRevisionId);
      }
      intent.current = null;
      setNotice(done);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const useAgain = (text: string) =>
    change("active", { text: translate(text as never) });
  const stop = (text: string) =>
    change("retired", {
      text: translate(text as never),
      undo: () => {
        setNotice(null);
        void useAgain("library.memory.toast.usedAgain");
      },
    });

  const openCorrect = (mode: "correct" | "approve") => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    intent.current = null;
    setFailure(null);
    setNotice(null);
    setChangedByOther(false);
    setTried(false);
    setDraft({
      content: latest.current.currentRevision?.body ?? "",
      reason: "",
      source: "",
    });
    setCorrecting(mode);
  };
  const closeCorrect = () => {
    setCorrecting(null);
    setTried(false);
    focusAfterPaint(() => opener.current);
  };
  const edit = (patch: Partial<typeof draft>) => {
    intent.current = null;
    setDraft({ ...draft, ...patch });
  };

  const submitCorrection = async () => {
    setTried(true);
    const missing = correctionMissing({
      content: draft.content,
      reason: draft.reason,
      sourceArtifactVersionId: draft.source,
    });
    if (missing.content || missing.reason || missing.source) return;
    const approve = correcting === "approve";
    let saved = false;
    setBusy(true);
    setFailure(null);
    try {
      const made = await api.createMemoryRevision({
        organizationId,
        id: latest.current.id,
        input: {
          content: draft.content.trim(),
          reason: draft.reason.trim(),
          sourceArtifactVersionId: draft.source,
        },
        idempotencyKey: key(),
      });
      if (!made.ok) throw made.error;
      mine.current.add(made.data.id);
      saved = true;
      intent.current = null;
      if (approve) {
        const fresh = await api.getMemory({
          organizationId,
          id: latest.current.id,
        });
        if (!fresh.ok) throw fresh.error;
        const approved = await api.updateMemory({
          organizationId,
          id: latest.current.id,
          status: "active",
          version: fresh.data.version,
          idempotencyKey: crypto.randomUUID(),
        });
        if (!approved.ok) throw approved.error;
      }
      setNotice({
        text: translate(
          (approve
            ? "library.memory.toast.correctedApproved"
            : "library.memory.toast.corrected") as never,
        ),
      });
      closeCorrect();
    } catch (error) {
      fail(error, saved);
      if (saved) setCorrecting(null);
    } finally {
      setBusy(false);
      refresh();
    }
  };

  if (!canManage) {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-testid="memory-admin-only"
      >
        {translate("library.memory.action.adminOnly" as never)}
      </p>
    );
  }

  const blocked = busy || offline;
  const missing = correctionMissing({
    content: draft.content,
    reason: draft.reason,
    sourceArtifactVersionId: draft.source,
  });
  const documents = [...(sources.data ?? [])]
    .filter((artifact) => artifact.currentVersionId !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
  const showMissing = (flag: boolean) => tried && flag;
  const row = cn(
    "flex gap-2",
    phone ? "flex-col" : "flex-wrap items-center",
  );
  const contentError = showMissing(missing.content)
    ? translate("library.memory.correct.errorContent" as never)
    : undefined;
  const reasonError = showMissing(missing.reason)
    ? translate("library.memory.correct.errorReason" as never)
    : undefined;
  const reasonHint = translate("library.memory.correct.reasonHint" as never);

  const failureNotice = failure === null
    ? null
    : (
      <div data-testid="memory-failure">
        <ArtifactNotice
          tone={failure.refusal === "stale" ? "warning" : "error"}
        >
          <div className="flex flex-col gap-1">
            {failure.savedOnly
              ? (
                <p>
                  {translate(
                    "library.memory.correct.savedNotApproved" as never,
                  )}
                </p>
              )
              : null}
            <p>
              {translate(`library.memory.refusal.${failure.refusal}` as never)}
            </p>
          </div>
        </ArtifactNotice>
      </div>
    );

  return (
    <div className="flex flex-col gap-4" data-testid="memory-actions">
      {notice === null ? null : (
        <AppToast
          tone="success"
          data-testid="memory-toast"
          message={notice.text}
          dismissLabel={translate("core.actions.dismiss")}
          action={notice.undo === undefined ? undefined : {
            label: translate("library.memory.toast.undo" as never),
            onClick: notice.undo,
          }}
          onDismiss={() => setNotice(null)}
        />
      )}
      {failureNotice}
      {changedByOther
        ? (
          <ArtifactNotice
            data-testid="memory-changed-by-other"
            tone={correcting === null ? "information" : "warning"}
          >
            {translate(
              (correcting === null
                ? "library.memory.live.corrected"
                : "library.memory.refusal.stale") as never,
            )}
          </ArtifactNotice>
        )
        : null}
      {actions.approve && correcting === null
        ? (
          <p className="text-sm text-muted-foreground">
            {translate("library.memory.fact.suggestedHint" as never)}
          </p>
        )
        : null}
      {correcting === null
        ? (
          <div className={row}>
            {actions.approve
              ? (
                <Button
                  type="button"
                  disabled={blocked}
                  onClick={() =>
                    void change("active", {
                      text: translate("library.memory.toast.approved" as never),
                    })}
                >
                  {translate("library.memory.action.approve" as never)}
                </Button>
              )
              : null}
            {actions.correctThenApprove
              ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={blocked}
                  onClick={() => openCorrect("approve")}
                >
                  {translate(
                    "library.memory.action.correctThenApprove" as never,
                  )}
                </Button>
              )
              : null}
            {actions.correct
              ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={blocked}
                  onClick={() => openCorrect("correct")}
                >
                  {translate("library.memory.action.correct" as never)}
                </Button>
              )
              : null}
            {actions.dontUse
              ? (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={blocked}
                  onClick={() => void stop("library.memory.toast.notUsed")}
                >
                  {translate("library.memory.action.dontUse" as never)}
                </Button>
              )
              : null}
            {actions.stopUsing
              ? (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={blocked}
                  onClick={() => setConfirmStop(true)}
                >
                  {translate("library.memory.action.stopUsing" as never)}
                </Button>
              )
              : null}
            {actions.useAgain
              ? (
                <Button
                  type="button"
                  disabled={blocked}
                  onClick={() =>
                    void useAgain("library.memory.toast.usedAgain")}
                >
                  {translate("library.memory.action.useAgain" as never)}
                </Button>
              )
              : null}
          </div>
        )
        : (
          <div
            className="flex flex-col gap-4"
            role="group"
            aria-label={translate("library.memory.correct.title" as never)}
            data-testid="memory-correct"
          >
            <h2 className="text-base font-medium">
              {translate("library.memory.correct.title" as never)}
            </h2>
            <FormField
              label={translate("library.memory.correct.content" as never)}
              htmlFor="memory-correct-content"
              required
              error={contentError}
            >
              <Textarea
                id="memory-correct-content"
                value={draft.content}
                onChange={(event) => edit({ content: event.target.value })}
                aria-describedby={fieldDescription(
                  "memory-correct-content",
                  contentError,
                  undefined,
                )}
                aria-invalid={showMissing(missing.content) || undefined}
                required
              />
            </FormField>
            <FormField
              label={translate("library.memory.correct.reason" as never)}
              hint={reasonHint}
              htmlFor="memory-correct-reason"
              required
              error={reasonError}
            >
              <Textarea
                id="memory-correct-reason"
                value={draft.reason}
                onChange={(event) => edit({ reason: event.target.value })}
                aria-describedby={fieldDescription(
                  "memory-correct-reason",
                  reasonError,
                  reasonHint,
                )}
                aria-invalid={showMissing(missing.reason) || undefined}
                required
              />
            </FormField>
            <div className="flex flex-col gap-1">
              {disconnected && sources.isPending ? <OfflineRead /> : (
                <>
                  <Combobox
                    label={`${
                      translate("library.memory.correct.source" as never)
                    } *`}
                    value={draft.source}
                    state={sources.isPending ? "loading" : undefined}
                    disabled={sources.isPending || sources.isError}
                    required
                    onChange={(event) => edit({ source: event.target.value })}
                    aria-invalid={showMissing(missing.source) || undefined}
                    options={[
                      {
                        value: "",
                        label: translate(
                          "library.memory.correct.sourceChoose" as never,
                        ),
                      },
                      ...documents.map((artifact) => ({
                        value: artifact.currentVersionId as string,
                        label: artifact.name,
                      })),
                    ]}
                  />
                  <p className="text-xs text-muted-foreground">
                    {sources.isPending
                      ? translate(
                        "library.memory.correct.sourceLoading" as never,
                      )
                      : sources.isError
                      ? translate("library.memory.correct.sourceError" as never)
                      : documents.length === 0
                      ? translate("library.memory.correct.sourceNone" as never)
                      : chosenArtifact !== undefined &&
                          chosenRevision !== undefined
                      ? translate(
                        "library.memory.correct.sourceVersion" as never,
                        {
                          name: chosenArtifact.name,
                          version: chosenRevision,
                        },
                      )
                      : translate("library.memory.correct.sourceHint" as never)}
                  </p>
                </>
              )}
              {showMissing(missing.source)
                ? (
                  <p className="text-xs text-destructive" role="alert">
                    {translate("library.memory.correct.errorSource" as never)}
                  </p>
                )
                : null}
            </div>
            <p className="text-sm text-muted-foreground">
              {translate("library.memory.correct.note" as never)}
            </p>
            <div className={row}>
              <Button
                type="button"
                disabled={blocked}
                onClick={() => void submitCorrection()}
              >
                {translate(
                  (correcting === "approve"
                    ? "library.memory.correct.saveApprove"
                    : "library.memory.correct.save") as never,
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={closeCorrect}
              >
                {translate("library.memory.correct.cancel" as never)}
              </Button>
            </div>
          </div>
        )}
      {offline
        ? (
          <p className="text-sm text-muted-foreground" role="status">
            {translate("library.memory.action.offline" as never)}
          </p>
        )
        : null}
      <ArtifactAlertDialog
        open={confirmStop}
        busy={busy}
        onOpenChange={(next) => !next && !busy && setConfirmStop(false)}
        title={translate("library.memory.stop.title" as never)}
        cancelAction={
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setConfirmStop(false)}
          >
            {translate("library.memory.stop.cancel" as never)}
          </Button>
        }
        confirmAction={
          <Button
            type="button"
            variant="destructive"
            disabled={blocked}
            onClick={() => {
              setConfirmStop(false);
              void stop("library.memory.toast.stopped");
            }}
          >
            {translate("library.memory.stop.confirm" as never)}
          </Button>
        }
      >
        <p>{translate("library.memory.stop.body" as never)}</p>
      </ArtifactAlertDialog>
    </div>
  );
}
