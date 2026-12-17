import {
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { EditorView } from "@codemirror/view";
import { createPortal } from "react-dom";
import { DocumentEditor } from "@/components/ui/code/document-editor";
import { DataText } from "@/components/page-layout";
import { PresenceRow } from "@/components/presence-row";
import { XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HelpTip } from "@/components/help-tip";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useBakeryApi } from "../api/context.tsx";
import type { DraftResponse } from "../api/client.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  loroExtensions,
  remoteCaretLayer,
  setRemoteCarets,
  showSuggestedRange,
  sizeLimit,
  suggestionTint,
} from "../collaboration/editor-binding.ts";
import { peopleOf } from "../collaboration/people.ts";
import { encodeCursorAt, remoteCarets } from "../collaboration/carets.ts";
import { useSession } from "../app/session-context.tsx";
import {
  ArtifactAlertDialog,
  ArtifactNotice,
  usePublish,
} from "./ArtifactPublish.tsx";
import {
  SuggestionsConfirm,
  SuggestionsPanel,
  useSuggestions,
} from "./ArtifactSuggestions.tsx";
/**
 * Opens an artifact's shared draft and edits it in place: the editor with
 * everyone's changes, who is here, where this person's own changes stand, and
 * what became of text the server did not keep (#71).
 */
import {
  CollaborationSession,
  DOCUMENT_LIMIT_BYTES,
  /** The side column's element for the suggestions; null on a phone (a sheet then). */
  type RefusedPiece,
  /** Leaves the editor for the version page (after "View version"). */
  type SocketLike,
  /** The version number last published, or null when nothing is. */
} from "../collaboration/session.ts";
import { LoadFailed, LoadingArea, useOffline } from "../shell/offline-read.tsx";

type Opened =
  | { readonly status: "loading" }
  | { readonly status: "forbidden" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly draft: DraftResponse };

const PRESENCE_COLORS = [1, 2, 3, 4, 5, 6] as const;

export function ArtifactEditor(
  { artifactId, onViewVersion, publishedVersion, suggestionsHost, taskId }: {
    readonly artifactId: string;
    readonly suggestionsHost: HTMLElement | null;
    readonly onViewVersion: () => void;
    readonly publishedVersion: number | null;
    readonly taskId: string;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<Opened>({ status: "loading" });
  const offline = useOffline();
  const waiting = offline && opened.status === "loading";
  useEffect(() => {
    const organizationId = scope.organizationId;
    if (organizationId === null) return;
    setOpened({ status: "loading" });
    if (waiting) return;
    const abort = new AbortController();
    void api.openArtifactDraft({
      organizationId,
      artifactId,
      signal: abort.signal,
    }).then((result) => {
      if (abort.signal.aborted) return;
      if (result.ok) setOpened({ status: "ready", draft: result.data });
      else if (
        result.error.kind === "problem" &&
        (result.error.problem.status === 403 ||
          result.error.problem.status === 404)
      ) setOpened({ status: "forbidden" });
      else setOpened({ status: "error" });
    });
    return () => abort.abort();
  }, [api, scope.organizationId, artifactId, attempt, waiting]);

  if (opened.status === "loading") {
    return (
      <LoadingArea page>
        <div
          aria-busy="true"
          aria-label={t("artifact.edit.loading")}
          className="flex flex-col gap-4"
        >
          <Skeleton className="motion-reduce:animate-none h-6 w-full" />
          <Skeleton className="motion-reduce:animate-none h-64 w-full" />
        </div>
      </LoadingArea>
    );
  }
  if (opened.status === "forbidden") {
    return (
      <ArtifactNotice tone="error">
        {t("artifact.edit.forbidden")}
      </ArtifactNotice>
    );
  }
  if (opened.status === "error") {
    return (
      <LoadFailed
        action={
          <Button onClick={() => setAttempt((n) => n + 1)} variant="outline">
            {t("artifact.edit.retry")}
          </Button>
        }
        description={t("artifact.edit.error.body")}
        title={t("artifact.edit.error.title")}
      />
    );
  }
  return (
    <OpenDraft
      artifactId={artifactId}
      canPublish={opened.draft.canPublish}
      draftId={opened.draft.id}
      onViewVersion={onViewVersion}
      publishedVersion={publishedVersion}
      suggestionsHost={suggestionsHost}
      taskId={taskId}
    />
  );
}

function OpenDraft(
  {
    artifactId,
    canPublish,
    draftId,
    onViewVersion,
    publishedVersion,
    suggestionsHost,
    taskId,
  }: {
    readonly artifactId: string;
    readonly canPublish: boolean;
    readonly draftId: string;
    readonly onViewVersion: () => void;
    readonly publishedVersion: number | null;
    readonly suggestionsHost: HTMLElement | null;
    readonly taskId: string;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const [session, setSession] = useState<CollaborationSession | null>(null);
  useEffect(() => {
    const organizationId = scope.organizationId;
    if (organizationId === null) return;
    const created = new CollaborationSession({
      draftId,
      createSocket: () =>
        new WebSocket(
          api.collaborationSocketUrl(organizationId),
        ) as unknown as SocketLike,
      storage: browserStorage(),
    });
    created.start();
    setSession(created);
    return () => {
      created.destroy();
      setSession(null);
    };
  }, [api, scope.organizationId, draftId]);
  return session
    ? (
      <DraftEditor
        artifactId={artifactId}
        canPublish={canPublish}
        draftId={draftId}
        onViewVersion={onViewVersion}
        publishedVersion={publishedVersion}
        session={session}
        suggestionsHost={suggestionsHost}
        taskId={taskId}
      />
    )
    : null;
}

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function DraftEditor(
  {
    artifactId,
    canPublish,
    draftId,
    onViewVersion,
    publishedVersion,
    session,
    suggestionsHost,
    taskId,
  }: {
    // Text this device kept from an earlier visit is told about once, on arrival.
    readonly suggestionsHost: HTMLElement | null;
    readonly artifactId: string;
    readonly canPublish: boolean;
    readonly draftId: string;
    readonly onViewVersion: () => void;
    readonly publishedVersion: number | null;
    readonly session: CollaborationSession;
    readonly taskId: string;
  },
) {
  const { translate: t, locale } = useI18n();
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [discarding, setDiscarding] = useState<RefusedPiece | null>(null);
  const [typedAt, setTypedAt] = useState(0);
  const typing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [restored] = useState(() =>
    session.getSnapshot().refused[0]?.typedAt ?? null
  );
  const [restoredShown, setRestoredShown] = useState(restored !== null);

  const time = useMemo(
    () =>
      // The editor binds to the session's document and starts again whenever the
      // session rebuilds it from the server's text.
      new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }),
    [locale],
  );
  const clock = (milliseconds: number) => time.format(new Date(milliseconds));
  const cursorRef = useRef<{ anchor: string; head: string } | null>(null);
  const typingNow = useRef(false);
  const announceRef = useRef(() => {});
  announceRef.current = () =>
    // Where this person's caret and selection are, for everyone else.
    session.setPresence({
      activity: "active",
      typing: typingNow.current,
      cursor: cursorRef.current,
    });
  const selfPrincipalId = useSession().identity?.principalId ?? null;
  const extensions = useMemo(
    () => [
      ...loroExtensions(session.document),
      sizeLimit(),
      // documentVersion is the rebuild signal; the document object changes with it.
      suggestionTint(),
      remoteCaretLayer(),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          const main = update.state.selection.main;
          const anchor = encodeCursorAt(session.document, main.anchor);
          const head = encodeCursorAt(session.document, main.head);
          cursorRef.current = anchor && head ? { anchor, head } : null;
          if (!update.docChanged) announceRef.current();
        }
        if (!update.docChanged) return;
        setTypedAt(Date.now());
      }),
    ],
    [session, snapshot.documentVersion],
  );
  useEffect(() => {
    if (typedAt === 0) return;
    typingNow.current = true;
    announceRef.current();
    if (typing.current !== null) clearTimeout(typing.current);
    typing.current = setTimeout(() => {
      typingNow.current = false;
      announceRef.current();
    }, 2000);
    return () => {
      if (typing.current !== null) clearTimeout(typing.current);
    };
  }, [session, typedAt]);
  useEffect(() => {
    if (snapshot.pendingCount === 0 && snapshot.refused.length === 0) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    globalThis.addEventListener("beforeunload", warn);
    return () => globalThis.removeEventListener("beforeunload", warn);
  }, [snapshot.pendingCount, snapshot.refused.length]);

  const people = useMemo(() => peopleOf(snapshot.participants), [
    snapshot.participants,
  ]);
  const colours = useRef(new Map<string, (typeof PRESENCE_COLORS)[number]>());
  const presence = people.map((person) => {
    if (!colours.current.has(person.principalId)) {
      colours.current.set(
        person.principalId,
        PRESENCE_COLORS[colours.current.size % PRESENCE_COLORS.length],
      );
      // Other people's carets, in the colours their avatars have.
    }
    return {
      id: person.principalId,
      name: person.displayName,
      kind: person.principalType === "human"
        ? "person" as const
        : "agent" as const,
      color: colours.current.get(person.principalId),
    };
  });
  useEffect(() => {
    const view = editorView.current;
    if (!view) return;
    view.dispatch({
      effects: setRemoteCarets.of(
        remoteCarets(session.document, snapshot.participants, selfPrincipalId)
          .map((caret) => ({
            name: caret.name,
            colour: colours.current.get(caret.principalId) ?? 1,
            anchor: caret.anchor,
            head: caret.head,
          })),
      ),
    });
  }, [
    session,
    snapshot.participants,
    snapshot.documentVersion,
    // Access removed: nothing will reconnect or save, so the save state is gone too.
    typedAt,
    selfPrincipalId,
    // Versions this person published themselves are not announced a second time.
  ]);
  // The line and the next number follow a version this person just published,
  // before the page's own list has been read again.
  const status = people
    .filter((person) => person.status !== "away" || people.length > 0)
    // The editor's own view, for returning focus to the text after publishing.
    .map((person) =>
      t(`artifact.edit.presence.${person.status}`, { name: person.displayName })
    )
    .join(" · ");
  const pieces = snapshot.refused;
  const ended = snapshot.connection === "ended";
  const bytesUsed = useSizeNote(session, snapshot.documentVersion, typedAt);
  const [ownVersion, setOwnVersion] = useState<number | null>(null);
  const latestVersion = Math.max(publishedVersion ?? 0, ownVersion ?? 0) ||
    null;
  const editorView = useRef<EditorView | null>(null);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const chosenRange = useRef<{ from: number; to: number } | null>(null);
  const suggestions = useSuggestions({
    document: session.document,
    documentTick: snapshot.documentVersion + typedAt,
    draftId,
    onSelectRange: (range) => {
      chosenRange.current = range;
      if (editorView.current) showSuggestedRange(editorView.current, range);
    },
  });
  const reshowChosen = () => {
    if (editorView.current && chosenRange.current) {
      showSuggestedRange(editorView.current, chosenRange.current);
    }
  };
  const publish = usePublish({
    artifactId,
    canPublish,
    draftId,
    focusEditor: () => editorView.current?.focus(),
    nextVersion: (latestVersion ?? 0) + 1,
    onPublished: setOwnVersion,
    onViewVersion,
    revoked: ended,
    saved: snapshot.saveState === "saved" && pieces.length === 0 && !ended,
    taskId,
  });

  const copy = (piece: RefusedPiece) =>
    void globalThis.navigator?.clipboard?.writeText(piece.text);
  const sheet = (
    <SidePanel
      dismissLabel={t("artifact.edit.sheet.close")}
      onOpenChange={setSheetOpen}
      open={sheetOpen && pieces.length > 0}
      title={t("artifact.edit.sheet.title")}
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm">{t("artifact.edit.sheet.intro")}</p>
        <Pieces
          clock={clock}
          copy={copy}
          onDiscard={setDiscarding}
          pieces={pieces}
          t={t}
        />
      </div>
    </SidePanel>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{t("artifact.edit.draft.badge")}</Badge>
            <HelpTip label={t("artifact.edit.draft.helpLabel")}>
              {t("artifact.edit.draft.help")}
            </HelpTip>
          </div>
          {publish.control}
        </div>
        <p className="text-sm text-foreground/70">
          {latestVersion === null
            ? t("artifact.edit.draft.lineNone")
            : t("artifact.edit.draft.line", { version: latestVersion })}
        </p>
      </div>
      <PresenceRow
        aria-label={t("artifact.edit.presence.label")}
        overflowLabel={t("artifact.edit.presence.more", {
          count: Math.max(presence.length - 5, 0),
        })}
        people={presence}
        saveLabel={ended
          ? undefined
          : t(`artifact.edit.save.${snapshot.saveState}`)}
        saveState={ended ? undefined : snapshot.saveState}
        status={status}
      />
      {publish.notices}
      {snapshot.banner?.kind === "published" &&
        snapshot.banner.versionNumber !== ownVersion && (
        <ArtifactNotice
          onDismiss={() => session.dismissBanner()}
          tone="information"
        >
          {snapshot.banner.name
            ? t("artifact.edit.banner.published", {
              name: snapshot.banner.name,
              version: snapshot.banner.versionNumber,
            })
            : t("artifact.edit.banner.publishedUnnamed", {
              version: snapshot.banner.versionNumber,
            })}
        </ArtifactNotice>
      )}
      {snapshot.banner?.kind === "replaced" && (
        <ArtifactNotice
          onDismiss={() => session.dismissBanner()}
          tone="information"
        >
          {t("artifact.edit.banner.replaced")}
        </ArtifactNotice>
      )}
      {snapshot.banner?.kind === "revoked" && (
        <ArtifactNotice tone="error">
          {t(
            pieces.length > 0
              ? "artifact.edit.banner.revokedUnsaved"
              : "artifact.edit.banner.revoked",
          )}
        </ArtifactNotice>
      )}
      {restoredShown && restored !== null && pieces.length > 0 &&
        snapshot.banner?.kind !== "revoked" && (
        <ArtifactNotice
          action={
            <Button
              onClick={() => {
                setRestoredShown(false);
                setSheetOpen(true);
              }}
              variant="outline"
            >
              {t("artifact.edit.restored.review")}
            </Button>
          }
          onDismiss={() => setRestoredShown(false)}
          tone="information"
        >
          {t("artifact.edit.restored.body", { time: clock(restored) })}
        </ArtifactNotice>
      )}
      {pieces.length > 0 && snapshot.banner?.kind !== "revoked" && (
        <ArtifactNotice
          action={
            <Button onClick={() => setSheetOpen(true)} variant="outline">
              {t("artifact.edit.refused.show")}
            </Button>
          }
          tone="error"
        >
          {pieces.length > 1
            ? t("artifact.edit.refused.many", { count: pieces.length })
            : pieces[0].cause === "stale"
            ? t("artifact.edit.refused.stale")
            : t("artifact.edit.refused.one")}
        </ArtifactNotice>
      )}
      {suggestionsHost === null &&
        suggestions.listed.length + (suggestions.phase === "failed" ? 1 : 0) >
          0 &&
        (
          <Button
            data-testid="suggestions-open"
            onClick={() => setSuggestionsOpen(true)}
            variant="outline"
          >
            {suggestions.phase === "failed" && suggestions.listed.length === 0
              ? t("artifact.edit.suggestions.titleNoCount")
              : t("artifact.edit.suggestions.title", {
                count: suggestions.listed.length,
              })}
          </Button>
        )}
      {suggestionsHost !== null &&
        createPortal(<SuggestionsPanel state={suggestions} />, suggestionsHost)}
      <SuggestionsConfirm state={suggestions} />
      {suggestionsHost === null && suggestionsOpen && (
        <SidePanel
          dismissLabel={t("artifact.edit.suggestions.sheetClose")}
          onOpenChange={setSuggestionsOpen}
          open
          title={suggestions.phase === "failed" &&
              suggestions.listed.length === 0
            ? t("artifact.edit.suggestions.titleNoCount")
            // Once the sheet is gone, show the text the card points at.
            : t("artifact.edit.suggestions.title", {
              count: suggestions.listed.length,
            })}
        >
          <SuggestionsPanel
            hideTitle
            afterChoose={() => {
              setSuggestionsOpen(false);
              globalThis.requestAnimationFrame(() => reshowChosen());
            }}
            state={suggestions}
          />
        </SidePanel>
      )}
      {bytesUsed >= DOCUMENT_LIMIT_BYTES && (
        <ArtifactNotice tone="warning">
          {t("artifact.edit.limit")}
        </ArtifactNotice>
      )}
      <DocumentEditor
        aria-label={t("artifact.edit.label")}
        data-testid="artifact-editor"
        extensions={extensions}
        key={snapshot.documentVersion}
        placeholder={t("artifact.edit.placeholder")}
        readOnly={snapshot.readOnly}
        onViewChange={(view) => {
          editorView.current = view;
        }}
      />
      {snapshot.banner?.kind === "revoked" && pieces.length > 0 && (
        <Pieces
          clock={clock}
          copy={copy}
          onDiscard={setDiscarding}
          pieces={pieces}
          t={t}
        />
      )}
      {sheet}
      {publish.dialog}
      <ArtifactAlertDialog
        cancelAction={
          <Button onClick={() => setDiscarding(null)} variant="outline">
            {t("artifact.edit.discard.cancel")}
          </Button>
        }
        confirmAction={
          <Button
            onClick={() => {
              if (discarding) session.discardRefused(discarding.id);
              setDiscarding(null);
            }}
            variant="destructive"
          >
            {t("artifact.edit.discard.confirm")}
          </Button>
        }
        onOpenChange={(open) => !open && setDiscarding(null)}
        open={discarding !== null}
        /** The size the shared text has reached, re-read when it changes. */
        title={t("artifact.edit.discard.title")}
      >
        <p>{t("artifact.edit.discard.body")}</p>
      </ArtifactAlertDialog>
    </div>
  );
}

function useSizeNote(
  // The document's own changes are the trigger.
  session: CollaborationSession,
  version: number,
  changedAt: number,
): number {
  return useMemo(
    () =>
      new TextEncoder().encode(session.document.getText("body").toString())
        .length,
    [session, version, changedAt],
  );
}

function Pieces(
  { clock, copy, onDiscard, pieces, t }: {
    readonly clock: (milliseconds: number) => string;
    readonly copy: (piece: RefusedPiece) => void;
    readonly onDiscard: (piece: RefusedPiece) => void;
    readonly pieces: readonly RefusedPiece[];
    readonly t: ReturnType<typeof useI18n>["translate"];
  },
) {
  return (
    <div className="flex flex-col gap-4">
      {[...pieces].sort((a, b) => b.typedAt - a.typedAt).map((piece) => (
        <div className="flex flex-col gap-2" key={piece.id}>
          <p className="text-xs text-foreground/70">
            {t("artifact.edit.sheet.typedAt", { time: clock(piece.typedAt) })}
          </p>
          <DataText className="break-words whitespace-pre-wrap">
            {piece.text}
          </DataText>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() =>
                copy(piece)}
              variant="outline"
            >
              {t("artifact.edit.sheet.copy")}
            </Button>
            <Button
              onClick={() =>
                onDiscard(piece)}
              variant="outline"
            >
              {t("artifact.edit.sheet.discard")}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}

function SidePanel(
  { children, dismissLabel, onOpenChange, open, title }: Readonly<{
    children: ReactNode;
    dismissLabel: string;
    onOpenChange: (open: boolean) => void;
    open: boolean;
    title: ReactNode;
  }>,
) {
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        aria-describedby={undefined}
        className="overflow-y-auto"
        showCloseButton={false}
        side="right"
      >
        <SheetHeader className="flex-row items-center justify-between gap-2">
          <SheetTitle>{title}</SheetTitle>
          <Button
            aria-label={dismissLabel}
            onClick={() => onOpenChange(false)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
