import { type ReactNode, useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeftIcon } from "lucide-react";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type { MemoryEntryResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { memoryRevisionsQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, waitsForConnection } from "../../shell/offline-read.tsx";
import { MemoryFactActions } from "./MemoryFactActions.tsx";
import {
  confidenceBand,
  type MemoryBadge,
  memoryBadge,
  sourceLine,
} from "./memory-state.ts";

export function memoryBadgeTone(
  badge: MemoryBadge,
): "neutral" | "success" | "warning" {
  return badge === "inUse"
    ? "success"
    : badge === "suggested"
    ? "warning"
    : "neutral";
}

export function MemoryFactSheet(
  { canManage, entry, onClose, onOpenSource, phone, repositoryName }: {
    readonly canManage: boolean;
    readonly entry: MemoryEntryResponse;
    readonly onClose: () => void;
    readonly onOpenSource: (href: string) => void;
    readonly phone: boolean;
    readonly repositoryName: string | null;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { locale, timeZone, translate } = useI18n();
  const revisions = useQuery(memoryRevisionsQueryOptions(api, scope, entry.id));
  const queryClient = useQueryClient();
  const [checking, setChecking] = useState(false);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["protected"] });
  const current = entry.currentRevision;
  const badge = memoryBadge(entry);
  const stateBadge = entry.status === "proposed"
    ? "suggested"
    : entry.status === "retired"
    ? "noLongerUsed"
    : "inUse";
  const takeFocus = useCallback((panel: HTMLDivElement | null) => {
    panel?.focus();
  }, []);
  const close = translate("library.memory.fact.close" as never);
  const source = sourceLine(entry);
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  const sourceVersionId = current?.sourceArtifactVersionId ?? null;
  const sourceHref = source.kind === "available" && sourceVersionId !== null
    ? `/files/versions/${sourceVersionId}`
    : null;
  const sourceText = source.kind === "available"
    ? translate("library.memory.source.boxAvailable" as never, {
      name: source.name,
      version: source.revision,
    })
    : "";
  const sourceBox = source.kind === "available"
    ? (
      <div className="flex flex-col gap-1" data-testid="memory-source">
        {sourceHref === null ? <p className="text-sm">{sourceText}</p> : (
          <>
            <p className="text-sm">
              <a
                className="font-medium underline underline-offset-4 hover:text-primary"
                href={sourceHref}
                onClick={(event) => {
                  if (
                    event.metaKey || event.ctrlKey || event.shiftKey ||
                    event.button !== 0
                  ) return;
                  event.preventDefault();
                  onOpenSource(sourceHref);
                }}
              >
                {sourceText}
              </a>
            </p>
            <p className="text-sm text-muted-foreground">
              {translate("library.memory.source.exactVersion" as never)}
            </p>
          </>
        )}
      </div>
    )
    : (
      <div data-testid="memory-source">
        <ArtifactNotice
          tone="information"
          action={source.kind === "unknown"
            ? (
              <Button
                type="button"
                variant="outline"
                disabled={checking}
                onClick={() => {
                  setChecking(true);
                  void refresh().finally(() => setChecking(false));
                }}
              >
                {translate(
                  (checking
                    ? "library.memory.source.checking"
                    : "library.memory.source.retry") as never,
                )}
              </Button>
            )
            : undefined}
        >
          <div className="flex flex-col gap-1">
            <p>
              <strong>
                {translate(
                  `library.memory.source.${source.kind}.title` as never,
                )}
              </strong>
            </p>
            <p>
              {translate(`library.memory.source.${source.kind}.body` as never)}
            </p>
          </div>
        </ArtifactNotice>
      </div>
    );

  const history = [...(revisions.data ?? [])].sort((a, b) =>
    b.revision - a.revision
  );
  const content = (
    <div className="flex flex-col gap-4">
      <DescriptionList>
        <DescriptionItem
          title={translate("library.memory.fact.source" as never)}
          description={sourceBox}
        />
        {current === null ? null : (
          <>
            <DescriptionItem
              title={translate("library.memory.fact.howSure" as never)}
              description={`${
                translate(
                  `library.memory.confidence.${
                    confidenceBand(current.confidence)
                  }` as never,
                )
              }. ${translate("library.memory.fact.howSureHelp" as never)}`}
            />
            <DescriptionItem
              title={translate("library.memory.fact.expires" as never)}
              description={current.expiresAt === null
                ? translate("library.memory.fact.never" as never)
                : date(current.expiresAt)}
            />
          </>
        )}
      </DescriptionList>
      <MemoryFactActions canManage={canManage} entry={entry} phone={phone} />
      <h2 className="text-base font-medium">
        {translate("library.memory.fact.history" as never)}
      </h2>
      {waitsForConnection(revisions)
        ? <OfflineRead message={translate("shell.states.historyOffline")} />
        : revisions.isPending
        ? (
          <p className="text-sm text-muted-foreground" role="status">
            {translate("library.memory.fact.historyLoading" as never)}
          </p>
        )
        : revisions.isError
        ? (
          <ArtifactNotice tone="error">
            {translate("library.memory.fact.historyError" as never)}
          </ArtifactNotice>
        )
        : (
          <div
            className="flex flex-col gap-4"
            role="list"
            data-testid="memory-history"
          >
            {history.map((revision) => (
              <div
                className="flex flex-col gap-1"
                role="listitem"
                key={revision.id}
              >
                <p
                  className={revision.id === current?.id
                    ? "text-sm"
                    : "text-sm text-muted-foreground"}
                >
                  {revision.body}
                </p>
                <p className="text-xs text-muted-foreground">
                  {[
                    revision.id === current?.id
                      ? translate(
                        `library.memory.badge.${stateBadge}` as never,
                      )
                      : translate("library.memory.fact.earlier" as never),
                    revision.createdByName === null ||
                      revision.createdByName === undefined
                      ? null
                      : translate("library.memory.fact.by" as never, {
                        name: revision.createdByName,
                      }),
                    date(revision.createdAt),
                    revision.reason === null ||
                      revision.reason === undefined
                      ? null
                      : translate("library.memory.fact.reason" as never, {
                        reason: revision.reason,
                      }),
                  ].filter((part) => part !== null).join(" · ")}
                </p>
              </div>
            ))}
          </div>
        )}
    </div>
  );
  return (
    <div
      ref={takeFocus}
      tabIndex={-1}
      data-testid="memory-fact"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <div className="flex flex-col gap-4">
        {phone ? null : <BackButton label={close} onClose={onClose} />}
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold" data-testid="memory-fact-body">
            {current?.body ?? ""}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <ToneBadge tone={memoryBadgeTone(badge)}>
              {translate(`library.memory.badge.${badge}` as never)}
            </ToneBadge>
            {repositoryName === null
              ? null
              : (
                <p className="text-sm text-muted-foreground">
                  {translate("library.memory.repository" as never, {
                    name: repositoryName,
                  })}
                </p>
              )}
          </div>
        </div>
        <FactPanel>{content}</FactPanel>
      </div>
    </div>
  );
}

function BackButton(
  { label, onClose }: { readonly label: string; readonly onClose: () => void },
) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        className="pointer-coarse:h-11"
        type="button"
        variant="ghost"
        onClick={onClose}
      >
        <ChevronLeftIcon aria-hidden="true" />
        {label}
      </Button>
    </div>
  );
}

function FactPanel({ children }: { readonly children: ReactNode }) {
  return <div className="rounded-lg border bg-card p-4">{children}</div>;
}

export function MemoryFactProblem(
  { kind, onClose, onRetry, phone }: {
    readonly kind: "missing" | "failed";
    readonly phone: boolean;
    readonly onClose: () => void;
    readonly onRetry: () => void;
  },
) {
  const { translate } = useI18n();
  const title = translate(
    (kind === "missing"
      ? "library.memory.fact.notFoundTitle"
      : "library.memory.fact.loadErrorTitle") as never,
  );
  const close = translate("library.memory.fact.close" as never);
  return (
    <div className="flex flex-col gap-4">
      {phone ? null : <BackButton label={close} onClose={onClose} />}
      <h1 className="text-xl font-semibold">{title}</h1>
      <FactPanel>
        <div className="flex flex-col gap-4" data-testid="memory-fact-missing">
          <p className="text-sm">
            {translate(
              (kind === "missing"
                ? "library.memory.fact.notFoundBody"
                : "library.memory.fact.loadErrorBody") as never,
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {kind === "failed"
              ? (
                <Button type="button" variant="outline" onClick={onRetry}>
                  {translate("library.memory.source.retry" as never)}
                </Button>
              )
              : null}
            <Button type="button" variant="outline" onClick={onClose}>
              {close}
            </Button>
          </div>
        </div>
      </FactPanel>
    </div>
  );
}
