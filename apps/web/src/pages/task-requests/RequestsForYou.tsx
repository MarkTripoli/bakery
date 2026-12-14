import { useState } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Notice } from "../task-conversation/Notice.tsx";
import { PanelArtifactLink } from "../task-tools/PanelArtifactLink.tsx";
import { formatDate, type MessageKey } from "@bakery/i18n";
import { useBakeryApi } from "../../api/context.tsx";
import type { RunRequestResponse } from "../../api/client.ts";
import {
  artifactsListQueryOptions,
  artifactVersionsQueryOptions,
  myRunRequestsQueryOptions,
  requireOrganization,
  taskRunIdsQueryOptions,
} from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { actionOf, stepWords, visibleRequests } from "./model.ts";
import { rereadRequests } from "./reread.ts";

type RequestKey = MessageKey extends infer Key
  ? Key extends `tasks.requests.${infer Suffix}` ? Suffix : never
  : never;

type Copy = (key: RequestKey, values?: Record<string, string>) => string;

type Props = Readonly<{
  taskId: string;
  currentRunId: string | null;
  online: boolean;
  onReviewStep: () => void;
  onShowQuestion: (questionId: string) => void;
}>;

export function RequestsForYou(props: Props) {
  return props.currentRunId === null ? null : <TaskRequests {...props} />;
}

function TaskRequests(props: Props) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const copy: Copy = (key, values) =>
    translate(`tasks.requests.${key}`, values);
  const runs = useQuery(taskRunIdsQueryOptions(api, scope, props.taskId));
  const runIds = [...new Set([props.currentRunId!, ...(runs.data ?? [])])];
  const reads = useQueries({
    queries: runIds.map((runId) => ({
      ...myRunRequestsQueryOptions(api, scope, runId),
      refetchOnWindowFocus: runId === props.currentRunId,
      refetchOnReconnect: runId === props.currentRunId,
    })),
  });
  const requests = visibleRequests(
    reads.flatMap((read) => read.data?.requests ?? []),
  );
  const runsFailed = runs.isError && runs.data === undefined &&
    failureStatus(runs.error) !== 403;
  const failed = runsFailed ||
      reads.some((read) => read.isError && read.data === undefined)
    ? (
      <Notice
        tone="warning"
        action={
          <Button
            variant="outline"
            size="xs"
            className="pointer-coarse:h-11"
            onClick={() => {
              void runs.refetch();
              reads.forEach((read) => void read.refetch());
            }}
          >
            {translate("tasks.conversation.retry")}
          </Button>
        }
      >
        {copy("loadFailed")}
      </Notice>
    )
    : null;
  if (requests.length === 0) return failed;
  return (
    <div
      aria-label={copy("heading")}
      data-slot="requests-for-you"
      data-ui-region="requests-for-you"
      role="region"
      className="flex flex-col gap-3 text-sm text-foreground"
    >
      <h2 className="text-xs font-normal text-muted-foreground">
        {copy("heading")}
      </h2>
      {failed}
      {requests.map((request) => (
        <RequestItem
          {...props}
          copy={copy}
          key={request.id}
          request={request}
        />
      ))}
    </div>
  );
}

function RequestItem(
  { request, copy, ...props }: Props & {
    readonly request: RunRequestResponse;
    readonly copy: Copy;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const date = formatDate(new Date(request.expiresAt), locale, {
    timeZone,
    dateStyle: "medium",
  });
  const asker = request.askedBy?.displayName ??
    copy(request.askedByKind === "workflow" ? "theWorkflow" : "someone");
  const group = request.audience?.name;
  const step = stepWords(translate, request);
  const action = actionOf(request);
  const title = group === undefined
    ? copy(`title.${request.intent}`, { asker })
    : copy(`titleGroup.${request.intent}`, { asker, group });
  const details = [
    step === null ? null : copy("step", { step }),
    group === undefined ? null : copy("anyOne"),
  ].filter((line) => line !== null).join(" ");
  return (
    <div
      data-request-id={request.id}
      data-request-status={request.status}
      className="flex flex-col gap-1"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p
          className={cn(
            "min-w-0 text-sm",
            action === null ? "text-muted-foreground" : "font-medium",
          )}
        >
          {title}
        </p>
        {request.askedByKind === "agent"
          ? (
            <>
              <span className="text-xs text-muted-foreground">
                {copy("agentBadge")}
              </span>
              <UI.HelpTip label={copy("agentHelpLabel")} placement="above">
                {copy("agentHelp", { asker })}
              </UI.HelpTip>
            </>
          )
          : null}
      </div>
      {details === ""
        ? null
        : <p className="text-xs text-muted-foreground">{details}</p>}
      {request.note === null ? null : <p className="text-sm">{request.note}</p>}
      {request.fallbackForName === null
        ? null
        : (
          <p className="text-xs text-muted-foreground">
            {copy("ownerFallback", { name: request.fallbackForName })}
          </p>
        )}
      {action === "fyi"
        ? null
        : request.status === "open"
        ? (
          <p className="text-xs text-muted-foreground">
            {copy("expires", { date })}
          </p>
        )
        : (
          <p className="text-sm text-muted-foreground">
            {copy(`closed.${request.status}`, { asker, date })}
          </p>
        )}
      {action === "approve"
        ? request.runId === props.currentRunId
          ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                size="sm"
                className="pointer-coarse:h-11"
                onClick={props.onReviewStep}
              >
                {copy("decide")}
              </Button>
            </div>
          )
          : (
            <p className="text-xs text-muted-foreground">
              {copy("runMovedOn")}
            </p>
          )
        : null}
      {action === "answer"
        ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              size="sm"
              className="pointer-coarse:h-11"
              onClick={() => props.onShowQuestion(request.questionId!)}
            >
              {copy("goToQuestion")}
            </Button>
          </div>
        )
        : null}
      {action === "review"
        ? (
          <ReviewLink
            copy={copy}
            taskId={props.taskId}
            versionId={request.artifactVersionId!}
          />
        )
        : null}
      {action === "take_over"
        ? <TakeOver copy={copy} online={props.online} request={request} />
        : null}
      {action === "fyi"
        ? <p className="text-xs text-muted-foreground">{copy("nothingToDo")}</p>
        : null}
    </div>
  );
}

function ReviewLink(
  { copy, taskId, versionId }: {
    readonly copy: Copy;
    readonly taskId: string;
    readonly versionId: string;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const artifacts = useQuery(
    artifactsListQueryOptions(api, scope, { taskId }),
  );
  const ids = (artifacts.data?.items ?? []).map((artifact) => artifact.id);
  const versions = useQueries({
    queries: ids.map((id) => artifactVersionsQueryOptions(api, scope, id)),
  });
  const at = versions.findIndex((read) =>
    read.data?.items.some((version) => version.id === versionId)
  );
  if (artifacts.isError || (at < 0 && versions.some((read) => read.isError))) {
    return (
      <p className="text-xs text-muted-foreground">{copy("documentUnread")}</p>
    );
  }
  if (at < 0) {
    const pending = artifacts.isPending ||
      versions.some((read) => read.isPending);
    return pending
      ? (
        <LoadingArea>
          <Skeleton className="h-4 w-1/2" />
        </LoadingArea>
      )
      : <p className="text-xs text-muted-foreground">{copy("documentGone")}</p>;
  }
  return (
    <div className="flex flex-col gap-1">
      <PanelArtifactLink
        taskId={taskId}
        artifactId={ids[at]}
        versionId={versionId}
      >
        {copy("openDocument")}
      </PanelArtifactLink>
      <p className="text-xs text-muted-foreground">{copy("commentAnswers")}</p>
    </div>
  );
}

function TakeOver(
  { copy, online, request }: {
    readonly copy: Copy;
    readonly online: boolean;
    readonly request: RunRequestResponse;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const restart = useMutation({
    mutationKey: ["runSteps.takeOver"],
    mutationFn: async () => {
      const result = await api.restartRunStep({
        organizationId: requireOrganization(scope),
        runId: request.runId,
        stepKey: request.stepKey!,
        ...(note.trim() === "" ? {} : { note: note.trim() }),
        idempotencyKey: key,
      });
      if (!result.ok) throw result.error;
    },
    onSettled: () => {
      void rereadRequests(queryClient, scope.organizationId, request.runId);
      void queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === "protected" &&
          queryKey[2] === scope.organizationId &&
          (queryKey[3] === "runSteps.list" || queryKey[3] === "runs.get"),
      });
    },
  });
  const id = `request-note-${request.id}`;
  return (
    <div className="flex flex-col gap-2 pt-1">
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-xs font-medium text-foreground">
          {copy("noteLabel")}
        </label>
        <Textarea
          id={id}
          aria-describedby={`${id}-hint`}
          maxLength={4000}
          name="note"
          onChange={(event) => setNote(event.target.value)}
          rows={3}
          value={note}
        />
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {copy("noteHint")}
        </p>
      </div>
      {restart.isError
        ? <Notice role="alert" tone="error">{copy("restartFailed")}</Notice>
        : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          className="pointer-coarse:h-11"
          aria-busy={restart.isPending || undefined}
          disabled={!online || restart.isPending || restart.isSuccess}
          onClick={() => restart.mutate()}
        >
          {restart.isPending && (
            <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
          )}
          {copy("restart")}
        </Button>
      </div>
    </div>
  );
}
