import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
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
  const notice = problem === null
    ? null
    : (
      <UI.InlineNotice role="alert" tone="error">
        {translate(
          problem === "offline"
            ? "library.workflow.offline"
            : "library.workflow.failed",
        )}
      </UI.InlineNotice>
    );
  const ready = single === undefined || versions.isSuccess;
  return (
    <UI.AlertDialog
      cancelAction={
        <UI.Button
          disabled={pending}
          onClick={onClose}
          variant="secondary"
        >
          {translate("core.actions.cancel")}
        </UI.Button>
      }
      confirmAction={
        <UI.Button
          disabled={pending || !ready}
          loading={pending}
          onClick={onConfirm}
          variant="primary"
        >
          {single === undefined
            ? translate("library.skill.usedBy.updateAll.confirm", {
              count: rows.length,
            })
            : translate("library.agent.skills.dialog.save")}
        </UI.Button>
      }
      onOpenChange={(next) => !next && !pending && onClose()}
      open
      state={pending ? "confirming" : "open"}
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
      <UI.Stack gap="compact">
        {single === undefined
          ? (
            <UI.Text>
              {translate("library.skill.usedBy.updateAll.body", { names })}
            </UI.Text>
          )
          : versions.isError
          ? (
            <UI.InlineNotice role="alert" tone="error">
              {translate("library.workflow.failed")}
            </UI.InlineNotice>
          )
          : versions.isPending
          ? (
            <LoadingArea>
              <UI.Skeleton shape="row" />
            </LoadingArea>
          )
          : (
            <>
              <UI.Text>
                {translate("library.agent.skills.dialog.use.body", {
                  agent: single.definitionName,
                  next: nextRevision(versions.data.items),
                  current: single.revision,
                  skill: skill.name,
                  version,
                })}
              </UI.Text>
              <SkillChangeNotes
                agentName={single.definitionName}
                currentRevision={single.revision}
                noneInUse={false}
              />
            </>
          )}
        {notice}
      </UI.Stack>
    </UI.AlertDialog>
  );
}

export function UsedByName({ row }: { readonly row: SkillUsage }) {
  const navigate = useNavigate();
  const agent = row.kind === "agent";
  const href = agent
    ? `/library/agents/${row.definitionId}`
    : `/library/workflows/${row.definitionId}`;
  return (
    <UI.Link
      variant="sentence"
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
    </UI.Link>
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
      <UI.InlineNotice role="status" tone="success">
        {translate("library.skill.usedBy.updated", { count: updated.length })}
      </UI.InlineNotice>
    );
  }
  return (
    <UI.InlineNotice role="status" tone="warning">
      <UI.Stack gap="compact">
        <UI.Text>
          {translate("library.skill.usedBy.partial.summary", {
            done: updated.length,
            count: total,
          })}
        </UI.Text>
        {left.map(({ row, reason }) => (
          <UI.Stack gap="tight" key={row.versionId}>
            <UI.Text>
              <UsedByName row={row} />
            </UI.Text>
            <UI.Text variant="muted">{translate(REASON[reason])}</UI.Text>
          </UI.Stack>
        ))}
      </UI.Stack>
    </UI.InlineNotice>
  );
}
