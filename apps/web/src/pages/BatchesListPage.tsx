import { useId } from "react";
import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { PageFrame } from "@/components/page-layout";
import { PageHero } from "@/components/ui/page-hero";
import { DataTable } from "@/components/ui/data-table";
import { Panel } from "@/components/ui/panel";
import { FailedState, LoadingRows } from "@/components/ui/list-state";
import { asyncKindForError } from "../app/async-state.ts";
import { IssueEmpty, IssueNoAccess } from "./issues/issue-states.tsx";
import { cn } from "@/lib/utils";
import { ToneBadge } from "@/components/tone-badge";
import type { BatchResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  batchesListQueryOptions,
  externalTicketQueryOptions,
} from "../api/query.ts";
import { useAccessRefusal } from "../app/no-access.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellActiveNavigation } from "../shell/shell-slots.tsx";
import {
  currentIssue,
  dollars,
  stateBadgeFor,
  waitingView,
  whyItEnded,
} from "./batches/batch-display.ts";
import { issueNumber, type IssueRow } from "./issue-state.ts";
import { say } from "./batches/say.ts";
import { BatchBreadcrumbs } from "./batches/BatchBreadcrumbs.tsx";
import { useBatchLookups } from "./batches/use-batch-lookups.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

const PAGE_SIZE = 25;
const BATCHES_PATH = "/tasks/issues/batches";
const NEW_BATCH_PATH = "/tasks/issues/batches/new";

export function BatchesListPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale } = useI18n();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const lookups = useBatchLookups();
  const readerPrincipalId = useSession().identity?.principalId ?? null;
  const repositoryFieldId = useId();

  const repositoryId = typeof search.repository === "string" &&
      search.repository !== ""
    ? search.repository
    : null;
  const list = useInfiniteQuery(
    batchesListQueryOptions(api, scope, { repositoryId, limit: PAGE_SIZE }),
  );
  const batches = list.data?.pages.flatMap((page) => page.items) ?? [];
  const refuses = useAccessRefusal();
  const forbidden = list.isError && refuses(list.error);

  const waitingBatches = batches.filter((batch) =>
    batch.state === "running" && waitingView(batch, readerPrincipalId) !== null
  );
  const waitingIssues = useQueries({
    queries: waitingBatches.map((batch) =>
      externalTicketQueryOptions(
        api,
        scope,
        currentIssue(batch)?.row.externalTicketId ?? "",
      )
    ),
  });
  const waitingNumber = (batch: BatchResponse): string | null => {
    const index = waitingBatches.findIndex((item) => item.id === batch.id);
    const row = index < 0
      ? undefined
      : (waitingIssues[index]?.data as IssueRow | undefined);
    const number = row === undefined ? null : issueNumber(row);
    return number === null ? null : String(number);
  };

  const open = (id: string) =>
    void navigate({
      to: "/tasks/issues/batches/$batchId",
      params: { batchId: id },
    });
  const startBatch = () =>
    void navigate({
      to: NEW_BATCH_PATH,
      search: { repository: repositoryId ?? undefined, issues: undefined },
    });
  const chooseRepository = (value: string) =>
    void navigate({
      to: BATCHES_PATH,
      search: { repository: value === "" ? undefined : value },
      replace: true,
    });

  const startButton = lookups.canControl
    ? (
      <Button
        variant="outline"
        className="pointer-coarse:h-11"
        onClick={startBatch}
      >
        {translate("batches.start" as never)}
      </Button>
    )
    : null;

  const repositoryLabel = (batch: BatchResponse) =>
    lookups.repositoryName(batch.repositoryId) ?? "—";
  const startedLine = (batch: BatchResponse) => {
    const name = lookups.personName(batch.startedBy);
    const when = lookups.time(batch.startedAt);
    return name === null
      ? when
      : translate("batches.cell.started" as never, { name, time: when });
  };
  const mergedShare = (batch: BatchResponse) =>
    Math.min(100, (batch.issuesDone / Math.max(batch.maxIssues, 1)) * 100);
  const mergedText = (batch: BatchResponse) =>
    translate("batches.cell.of" as never, {
      done: batch.issuesDone,
      max: batch.maxIssues,
    });
  const spentText = (batch: BatchResponse) =>
    batch.maxSpendUsd === null
      ? lookups.money(dollars(batch.spentUsd))
      : translate("batches.cell.of" as never, {
        done: lookups.money(dollars(batch.spentUsd)),
        max: lookups.money(dollars(batch.maxSpendUsd)),
      });
  const whyText = (batch: BatchResponse) => {
    const why = whyItEnded(batch, waitingNumber(batch));
    if (why === null) return "";
    const text = say(translate, why);
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  };
  const stateBadge = (batch: BatchResponse) => {
    const badge = stateBadgeFor(batch, waitingView(batch, readerPrincipalId));
    return (
      <ToneBadge tone={badge.tone}>{translate(badge.key as never)}</ToneBadge>
    );
  };
  const openButton = (batch: BatchResponse) => (
    <Button
      variant="outline"
      size="sm"
      className="pointer-coarse:h-11"
      aria-label={translate("batches.openBatch" as never, {
        repository: repositoryLabel(batch),
      })}
      onClick={() => open(batch.id)}
    >
      {translate("batches.open" as never)}
    </Button>
  );
  const repositoryLink = (batch: BatchResponse) => (
    <InlineLink
      href={`${BATCHES_PATH}/${batch.id}`}
      onClick={(event) => {
        event.preventDefault();
        open(batch.id);
      }}
    >
      {repositoryLabel(batch)}
    </InlineLink>
  );

  const toolbar = (
    <div className="flex flex-col items-start gap-2 md:flex-row md:flex-wrap md:items-end md:justify-between">
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={repositoryFieldId}>
          {translate("batches.list.repositoryLabel" as never)}
        </Label>
        <NativeSelect
          id={repositoryFieldId}
          value={repositoryId ?? ""}
          onChange={(event) => chooseRepository(event.target.value)}
        >
          <NativeSelectOption value="">
            {translate("batches.list.allRepositories" as never)}
          </NativeSelectOption>
          {lookups.repositories.map((repository) => (
            <NativeSelectOption key={repository.id} value={repository.id}>
              {repository.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {list.isSuccess && batches.length > 0
        ? (
          <p className="text-sm text-subtle">
            {list.hasNextPage
              ? translate("batches.list.showing" as never, {
                shown: batches.length,
              })
              : translate("batches.list.count" as never, {
                count: batches.length,
              })}
          </p>
        )
        : null}
    </div>
  );

  let body;
  if (forbidden) {
    body = <IssueNoAccess page={translate("batches.title" as never)} />;
  } else if (list.isError) {
    body = (
      <FailedState
        body={translate("issues.error.description" as never)}
        kind={asyncKindForError(list.error) === "offline"
          ? "offline"
          : "server-error"}
        onRetry={() => void list.refetch()}
        retryLabel={translate("batches.retry" as never)}
        title={translate("batches.error.title" as never)}
      />
    );
  } else if (list.isPending) {
    body = (
      <LoadingArea page>
        <div
          role="list"
          aria-label={translate("batches.list.caption" as never)}
          aria-busy="true"
        >
          <div role="listitem">
            <LoadingRows
              label={translate("batches.list.caption" as never)}
              rows={3}
            />
          </div>
        </div>
      </LoadingArea>
    );
  } else if (batches.length === 0) {
    body = (
      <IssueEmpty
        title={translate("batches.empty.title" as never)}
        body={translate("batches.empty.description" as never)}
      />
    );
  } else {
    body = (
      <Panel className="min-w-0">
        <DataTable<BatchResponse>
          caption={translate("batches.list.caption" as never)}
          captionHidden
          columns={[
            {
              id: "repository",
              header: translate("batches.col.repository" as never),
              cell: (batch) => (
                <span className="font-medium">{repositoryLink(batch)}</span>
              ),
            },
            {
              id: "state",
              header: translate("batches.col.state" as never),
              width: "132px",
              cell: stateBadge,
            },
            {
              id: "merged",
              header: translate("batches.col.merged" as never),
              width: "128px",
              cell: (batch) => (
                <div className="flex flex-col gap-1">
                  <span>{mergedText(batch)}</span>
                  <Progress
                    aria-label={translate("batches.col.merged" as never)}
                    aria-valuetext={mergedText(batch)}
                    className="w-24"
                    value={mergedShare(batch)}
                  />
                </div>
              ),
            },
            {
              id: "spent",
              header: translate("batches.col.spent" as never),
              width: "132px",
              cell: spentText,
            },
            {
              id: "started",
              header: translate("batches.col.started" as never),
              width: "260px",
              cell: startedLine,
            },
            {
              id: "why",
              header: translate("batches.col.why" as never),
              width: "200px",
              cell: (batch) => (
                <span
                  className={cn(
                    batch.state === "finished" ? null : "text-subtle",
                  )}
                >
                  {whyText(batch)}
                </span>
              ),
            },
            {
              id: "open",
              header: (
                <span className="sr-only">
                  {translate("batches.open" as never)}
                </span>
              ),
              width: "96px",
              align: "end",
              cell: openButton,
            },
          ]}
          getRowAttributes={(batch) => ({ "data-batch-id": batch.id })}
          getRowKey={(batch) => batch.id}
          inset="edge"
          rows={batches}
          rowSize="auto"
          state="ready"
          variant="ruled"
        />
      </Panel>
    );
  }

  return (
    <>
      <ShellActiveNavigation id="work" />
      <BatchBreadcrumbs />
      <PageFrame wide data-testid="batches-page">
        <PageHero
          actions={startButton}
          lead={translate("batches.description" as never)}
          title={translate("batches.title" as never)}
        />
        {forbidden ? null : toolbar}
        {body}
        {list.hasNextPage
          ? (
            <Button
              variant="outline"
              className="w-fit pointer-coarse:h-11"
              disabled={list.isFetchingNextPage}
              aria-busy={list.isFetchingNextPage || undefined}
              onClick={() => void list.fetchNextPage()}
            >
              {translate("batches.list.loadMore" as never)}
            </Button>
          )
          : null}
      </PageFrame>
    </>
  );
}
