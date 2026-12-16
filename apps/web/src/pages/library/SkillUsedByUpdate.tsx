import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Skeleton } from "@/components/ui/skeleton";
import { ArtifactAlertDialog, ArtifactNotice } from "../ArtifactPublish.tsx";
import type { SkillResponse, SkillUsage } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  agentQueryOptions,
  agentVersionsQueryOptions,
} from "../../api/query.ts";
import { asyncKindForError, failureStatus } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import {
  bindingsOf,
  nextRevision,
  rebindSkill,
  versionInputFor,
} from "./agent-skills-state.ts";
import { SkillChangeNotes } from "./AgentSkillDialogs.tsx";

type AgentOutcome = "updated" | "changed" | "offline" | "failed";

export type UpdateOutcome = {
  readonly updated: readonly SkillUsage[];
  readonly changed: readonly SkillUsage[];
  readonly failed: readonly SkillUsage[];
  readonly notTried: readonly SkillUsage[];
  readonly problem: "offline" | "failed" | null;
};

function outcomeOfError(error: unknown): AgentOutcome {
  if (asyncKindForError(error) === "offline") return "offline";
  const status = failureStatus(error);
  return status === 409 || status === 412 ? "changed" : "failed";
}

export function useAgentVersionsInUse(
  items: readonly SkillUsage[],
  enabled: boolean,
): ReadonlyMap<string, string | null> {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const agentIds = enabled
    ? [
      ...new Set(
        items.filter((item) => item.kind === "agent").map((item) =>
          item.definitionId
        ),
      ),
    ]
    : [];
  const reads = useQueries({
    queries: agentIds.map((id) => agentQueryOptions(api, scope, id)),
  });
  return new Map(
    agentIds.flatMap((id, index) => {
      const agent = reads[index]?.data;
      return agent === undefined ? [] : [[id, agent.activeVersionId] as const];
    }),
  );
}

export function useUpdateAgents(skill: SkillResponse) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const organizationId = scope.organizationId as string;
  const toVersionId = skill.activeVersionId;

  const updateOne = async (row: SkillUsage): Promise<AgentOutcome> => {
    if (toVersionId === null) return "failed";
    try {
      const agent = await queryClient.fetchQuery({
        ...agentQueryOptions(api, scope, row.definitionId),
        staleTime: 0,
      });
      if (agent.activeVersionId !== row.versionId) return "changed";
      const versions = await queryClient.fetchQuery({
        ...agentVersionsQueryOptions(api, scope, row.definitionId),
        staleTime: 0,
      });
      const base = versions.items.find((item) => item.id === row.versionId);
      if (base === undefined || versions.truncated) return "failed";
      const created = await api.createAgentVersion({
        organizationId,
        agentId: agent.id,
        input: await versionInputFor(
          base,
          nextRevision(versions.items),
          rebindSkill(bindingsOf(base), row.skillVersionIds, toVersionId),
        ),
        idempotencyKey: crypto.randomUUID(),
      });
      if (!created.ok) return outcomeOfError(created.error);
      const activated = await api.activateAgentVersion({
        organizationId,
        id: agent.id,
        versionId: created.data.id,
        version: agent.version,
        idempotencyKey: crypto.randomUUID(),
      });
      return activated.ok ? "updated" : outcomeOfError(activated.error);
    } catch (error) {
      return outcomeOfError(error);
    }
  };

  return useMutation({
    mutationKey: ["skills.updateAgents"],
    mutationFn: async (rows: readonly SkillUsage[]): Promise<UpdateOutcome> => {
      const updated: SkillUsage[] = [];
      const changed: SkillUsage[] = [];
      const failed: SkillUsage[] = [];
      const notTried: SkillUsage[] = [];
      let problem: UpdateOutcome["problem"] = null;
      for (const [index, row] of rows.entries()) {
        const outcome = await updateOne(row);
        if (outcome === "updated") updated.push(row);
        else if (outcome === "changed") changed.push(row);
        else if (outcome === "failed") {
          problem = outcome;
          failed.push(row);
        } else {
          problem = outcome;
          notTried.push(...rows.slice(index));
          break;
        }
      }
      return { updated, changed, failed, notTried, problem };
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });
}

export function UpdateAgentsDialog(
  { skill, rows, pending, problem, onConfirm, onClose }: {
    readonly skill: SkillResponse;
    readonly rows: readonly SkillUsage[];
    readonly pending: boolean;
    readonly problem: UpdateOutcome["problem"];
    readonly onConfirm: () => void;
    readonly onClose: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale } = useI18n();
  const single = rows.length === 1 ? rows[0] : undefined;
  const versions = useQuery({
    ...agentVersionsQueryOptions(api, scope, single?.definitionId ?? ""),
    enabled: single !== undefined,
  });
  const version = skill.activeRevision ?? 0;
  const names = new Intl.ListFormat(locale, {
    style: "long",
    type: "conjunction",
  }).format(rows.map((row) => row.definitionName));
  const notice = problem === null ? null : (
    <ArtifactNotice tone="error">
      {translate(
        problem === "offline"
          ? "library.workflow.offline"
          : "library.workflow.failed",
      )}
    </ArtifactNotice>
  );
  const ready = single === undefined || versions.isSuccess;
  return (
    <ArtifactAlertDialog
      busy={pending}
      cancelAction={
        <Button
          disabled={pending}
          onClick={onClose}
          variant="outline"
        >
          {translate("core.actions.cancel")}
        </Button>
      }
      confirmAction={
        <Button
          disabled={pending || !ready}
          aria-busy={pending || undefined}
          onClick={onConfirm}
          variant="default"
        >
          {pending
            ? <Loader2Icon aria-hidden="true" className="animate-spin" />
            : null}
          {single === undefined
            ? translate("library.skill.usedBy.updateAll.confirm", {
              count: rows.length,
            })
            : translate("library.agent.skills.dialog.save")}
        </Button>
      }
      onOpenChange={(next) => !next && !pending && onClose()}
      open
      title={single === undefined
        ? translate("library.skill.usedBy.updateAll.title", {
          count: rows.length,
          skill: skill.name,
          version,
        })
        : translate("library.agent.skills.dialog.use.title", {
          skill: skill.name,
          version,
          agent: single.definitionName,
        })}
    >
      <div className="flex flex-col gap-2">
        {single === undefined
          ? (
            <p className="text-sm">
              {translate("library.skill.usedBy.updateAll.body", { names })}
            </p>
          )
          : versions.isError
          ? (
            <ArtifactNotice tone="error">
              {translate("library.workflow.failed")}
            </ArtifactNotice>
          )
          : versions.isPending
          ? (
            <LoadingArea>
              <Skeleton className="h-9 w-full motion-reduce:animate-none" />
            </LoadingArea>
          )
          : (
            <>
              <p className="text-sm">
                {translate("library.agent.skills.dialog.use.body", {
                  agent: single.definitionName,
                  next: nextRevision(versions.data.items),
                  current: single.revision,
                  skill: skill.name,
                  version,
                })}
              </p>
              <SkillChangeNotes
                agentName={single.definitionName}
                currentRevision={single.revision}
                noneInUse={false}
              />
            </>
          )}
        {notice}
      </div>
    </ArtifactAlertDialog>
  );
}

export function UsedByName({ row }: { readonly row: SkillUsage }) {
  const navigate = useNavigate();
  const agent = row.kind === "agent";
  const href = agent
    ? `/library/agents/${row.definitionId}`
    : `/library/workflows/${row.definitionId}`;
  return (
    <InlineLink
      href={href}
      onClick={(event) => {
        event.preventDefault();
        void (agent
          ? navigate({
            to: "/library/agents/$agentId",
            params: { agentId: row.definitionId },
          })
          : navigate({
            to: "/library/workflows/$workflowId",
            params: { workflowId: row.definitionId },
          }));
      }}
    >
      {row.definitionName}
    </InlineLink>
  );
}

const REASON = {
  changed: "library.skill.usedBy.partial.changed",
  failed: "library.skill.usedBy.partial.failed",
  notTried: "library.skill.usedBy.partial.notTried",
} as const;

export function UpdateOutcomeNotice(
  { outcome, total }: {
    readonly outcome: UpdateOutcome;
    readonly total: number;
  },
) {
  const { translate } = useI18n();
  const { updated, changed, failed, notTried } = outcome;
  const left = [
    ...changed.map((row) => ({ row, reason: "changed" as const })),
    ...failed.map((row) => ({ row, reason: "failed" as const })),
    ...notTried.map((row) => ({ row, reason: "notTried" as const })),
  ];
  if (left.length === 0) {
    return (
      <ArtifactNotice tone="success">
        {translate("library.skill.usedBy.updated", { count: updated.length })}
      </ArtifactNotice>
    );
  }
  return (
    <ArtifactNotice tone="warning">
      <div className="flex flex-col gap-2">
        <p className="text-sm">
          {translate("library.skill.usedBy.partial.summary", {
            done: updated.length,
            count: total,
          })}
        </p>
        {left.map(({ row, reason }) => (
          <div className="flex flex-col gap-1" key={row.versionId}>
            <p className="text-sm">
              <UsedByName row={row} />
            </p>
            <p className="text-sm text-foreground/70">
              {translate(REASON[reason])}
            </p>
          </div>
        ))}
      </div>
    </ArtifactNotice>
  );
}
