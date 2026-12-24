import { Fragment, useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineLink } from "@/components/ui/inline-link";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  workflowPresetsQueryOptions,
} from "../api/query.ts";
import type { TicketPresetId, TicketRequestIntent } from "../api/client.ts";
import { failureStatus } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { issueNumber, type IssueRow, issueSnapshot } from "./issue-state.ts";
import { SOURCE_PRESETS } from "./issue-sources.ts";
import { presetCopy } from "./task-composer-labels.ts";
import { turnedOffModelSentences } from "./turned-off-model.ts";
import { WorkflowChoice } from "./WorkflowChoice.tsx";
import { LINK_SLOT, withLink } from "./with-link.tsx";
import { usd } from "../screens/usage/usage-money.ts";

const DEFAULT_AGENT_REASONS = new Set([
  "default_writer_agent_unset",
  "default_writer_agent_unusable",
  "default_reviewer_agent_unset",
  "default_reviewer_agent_unusable",
]);

function agentsMissing(
  availability:
    | { status: string; reasons: readonly string[] }
    | null
    | undefined,
): boolean {
  return availability?.status === "setup_required" &&
    availability.reasons.some((reason) => DEFAULT_AGENT_REASONS.has(reason));
}

type TurnedOffAgent = { readonly id: string; readonly name: string };

type PresetRefusal =
  | {
    readonly kind: "modelOff";
    readonly reasons: readonly string[];
    readonly modelName: string | null;
  }
  | {
    readonly kind: "budget";
    readonly amount: string | null;
    readonly available: string | null;
  }
  | { readonly kind: "readFailed" }
  | { readonly kind: "other"; readonly reason: string | null };

type PresetAvailability =
  | {
    readonly reasons: readonly string[];
    readonly minimumBudgetLimitUsd?: string | null;
    readonly availableBudgetUsd?: string;
    readonly turnedOffAgent?: TurnedOffAgent;
  }
  | null
  | undefined;

function presetRefusalFrom(
  reread: {
    readonly isError: boolean;
    readonly data?: {
      readonly items: readonly {
        readonly id: string;
        readonly availability?: PresetAvailability;
      }[];
    };
  },
): PresetRefusal {
  if (reread.isError) return { kind: "readFailed" };
  const availability = reread.data?.items.find((item) =>
    item.id === "content-factory"
  )?.availability;
  const reasons = availability?.reasons ?? [];
  const modelName = availability?.turnedOffAgent?.name ?? null;
  if (turnedOffModelSentences(reasons, modelName, false).length > 0) {
    return { kind: "modelOff", reasons, modelName };
  }
  if (reasons.includes("budget_below_reservation")) {
    return {
      kind: "budget",
      amount: availability?.minimumBudgetLimitUsd ?? null,
      available: availability?.availableBudgetUsd ?? null,
    };
  }
  return { kind: "other", reason: reasons[0] ?? null };
}

const REFUSAL_REASON_KEYS: Readonly<Record<string, string>> = {
  no_active_profile: "issues.start.refused.reason.no_active_profile",
  repository_archived: "issues.start.refused.reason.repository_archived",
  application_archived: "issues.start.refused.reason.application_archived",
  coding_agent_unbound: "issues.start.refused.reason.coding_agent_unbound",
  coding_agent_unbilled: "issues.start.refused.reason.coding_agent_unbilled",
  coding_agent_capability_denied:
    "issues.start.refused.reason.coding_agent_capability_denied",
  coding_agent_unpriced: "issues.start.refused.reason.coding_agent_unpriced",
  review_agent_unavailable:
    "issues.start.refused.reason.review_agent_unavailable",
  repair_agent_unavailable:
    "issues.start.refused.reason.repair_agent_unavailable",
  profile_effect_denied: "issues.start.refused.reason.profile_effect_denied",
  required_check_missing: "issues.start.refused.reason.required_check_missing",
  budget_below_reservation:
    "issues.start.refused.reason.budget_below_reservation",
  budget_policy_unavailable:
    "issues.start.refused.reason.budget_policy_unavailable",
  media_connection_missing:
    "issues.start.refused.reason.media_connection_missing",
  media_connection_ambiguous:
    "issues.start.refused.reason.media_connection_ambiguous",
};

function money(amount: string): string {
  return usd(amount, (smallest) => smallest);
}

function presetSetupRefusal(error: unknown): boolean {
  if (failureStatus(error) !== 409) return false;
  const problem = (error as {
    problem?: {
      issueCodes?: readonly string[];
      issues?: readonly { code?: string }[];
    };
  }).problem;
  const codes = [
    ...(problem?.issueCodes ?? []),
    ...(problem?.issues ?? []).map((issue) => issue.code),
  ];
  return codes.includes("preset_setup_required");
}

/** What a refused start says, from the server's answer. */
export type StartRefusal =
  | "notReady"
  | "changed"
  | "unavailable"
  | "notAllowed"
  | "gone"
  | "failed";

/** Maps a failed start to what the person is told: not ready (409), changed since opened (412), GitHub not answering (503). */
export function startRefusal(error: unknown): StartRefusal {
  const status = failureStatus(error);
  if (status === 409) return "notReady";
  if (status === 412) return "changed";
  if (status === 503) return "unavailable";
  if (status === 403) return "notAllowed";
  if (status === 404) return "gone";
  return "failed";
}

/**
 * The confirmation before work starts on an issue, shared by the list and the
 * issue page. It names the built-in workflow the repository runs and lets the
 * person run the other one for this issue only; "Plan first" writes a plan and
 * waits for approval. A second press, or a second person, finds the work
 * already under way and is shown that, not an error.
 */
export function StartWorkDialog(
  {
    intent,
    onClose,
    onDone,
    onRefused,
    policyRevision,
    repositoryId,
    row,
    sourcePreset,
  }: {
    readonly intent: TicketRequestIntent;
    readonly onClose: () => void;
    /** The request was made, or the issue was already being worked on. */
    readonly onDone: () => void;
    readonly onRefused: (refusal: StartRefusal) => void;
    readonly policyRevision: number | null;
    readonly repositoryId: string | null;
    readonly row: IssueRow;
    readonly sourcePreset: TicketPresetId | null;
  },
) {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const number = issueNumber(row);
  const { repository } = issueSnapshot(row);
  const [preset, setPreset] = useState<TicketPresetId | null>(sourcePreset);
  const [attempts, setAttempts] = useState(0);
  const [agentsTried, setAgentsTried] = useState(false);
  const [presetRefusal, setPresetRefusal] = useState<PresetRefusal | null>(
    null,
  );
  const tried = attempts > 0;
  const presets = useQuery(
    workflowPresetsQueryOptions(api, scope, repositoryId),
  );
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const chosenAvailability = presets.data?.items.find((item) =>
    item.id === preset
  )?.availability;
  const needsDefaultAgents = preset === "content-factory" &&
    agentsMissing(chosenAvailability);
  const presetsLoading = preset === "content-factory" && presets.isPending;
  const fieldId = useId();
  useEffect(() => {
    if (attempts === 0) return;
    document.getElementById(fieldId)?.focus();
  }, [attempts, fieldId]);
  const start = useMutation({
    mutationKey: ["ticketRequests.create"],
    mutationFn: async () => {
      if (preset === null) throw new Error("no workflow chosen");
      const result = await api.tickets.request({
        organizationId: scope.organizationId as string,
        id: row.id,
        intent,
        expectedSourcePolicyRevision: policyRevision as number,
        requirementsDigest: row.requirementsDigest,
        // Only a different choice is sent: the repository's own runs otherwise.
        ...(preset === sourcePreset ? {} : { preset }),
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
      onDone();
    },
    onError: async (error) => {
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
      if (preset === "content-factory" && presetSetupRefusal(error)) {
        const reread = await presets.refetch();
        const rereadAvailability = reread.data?.items.find((item) =>
          item.id === preset
        )?.availability;
        const missing = !reread.isError &&
          rereadAvailability?.turnedOffAgent === undefined &&
          agentsMissing(rereadAvailability);
        if (missing) {
          setAgentsTried(true);
          setAttempts((count) => count + 1);
          return;
        }
        setPresetRefusal(presetRefusalFrom(reread));
        setAttempts((count) => count + 1);
        return;
      }
      onRefused(startRefusal(error));
    },
  });
  const plan = intent === "plan";
  const refusalError = (refusal: PresetRefusal) => {
    if (refusal.kind === "modelOff") {
      return turnedOffModelSentences(
        refusal.reasons,
        refusal.modelName,
        isAdmin,
      ).map(({ key, agent, href }, position) => {
        const sentence = translate(key as never, { agent: agent ?? "" });
        return (
          <Fragment key={key}>
            {position === 0 ? null : " "}
            {href === undefined
              ? sentence
              : <InlineLink href={href}>{sentence}</InlineLink>}
          </Fragment>
        );
      });
    }
    if (refusal.kind === "budget") {
      return `${
        refusal.amount === null || refusal.available === null
          ? translate("issues.start.refused.budgetLow" as never)
          : translate("issues.start.refused.budget" as never, {
            amount: money(refusal.amount),
            available: money(refusal.available),
          })
      } ${translate("issues.start.refused.budgetNext" as never)}`;
    }
    if (refusal.kind === "readFailed") {
      return translate("issues.start.refused.readFailed" as never);
    }
    const key = refusal.reason === null
      ? undefined
      : REFUSAL_REASON_KEYS[refusal.reason];
    return translate((key ?? "issues.start.refused.other") as never);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !start.isPending && onClose()}
    >
      <DialogContent
        aria-busy={start.isPending || undefined}
        data-state-detail={start.isPending ? "confirming" : "open"}
        role="alertdialog"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {translate("issues.start.title" as never, { number: number ?? "" })}
          </DialogTitle>
          <DialogDescription>
            {translate(
              (plan ? "issues.start.bodyPlan" : "issues.start.body") as never,
              { repository },
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2" data-testid="start-work-workflow">
          <WorkflowChoice
            disabled={start.isPending}
            error={tried && preset === null
              ? translate("issues.start.workflowRequired" as never)
              : agentsTried && needsDefaultAgents
              ? isAdmin
                ? withLink(
                  translate("issues.settings.workflow.needsDefaultAgents", {
                    defaultAgents: LINK_SLOT,
                  }),
                  <InlineLink href="/settings/organization/default-agents">
                    {translate("issues.settings.workflow.defaultAgentsPage")}
                  </InlineLink>,
                )
                : translate("issues.next.askAdminDefaultAgents" as never)
              : presetRefusal !== null && preset === "content-factory"
              ? refusalError(presetRefusal)
              : undefined}
            id={fieldId}
            items={SOURCE_PRESETS.map((id) => ({
              id,
              title: presetCopy(translate, id).title,
              description: presetCopy(translate, id).description,
            }))}
            label={translate("issues.start.workflow" as never)}
            onChange={(id) => {
              setAgentsTried(false);
              setPresetRefusal(null);
              setPreset(SOURCE_PRESETS.find((one) => one === id) ?? null);
            }}
            placeholder={translate("issues.start.workflowPlaceholder" as never)}
            value={preset ?? ""}
          />
          {presetRefusal?.kind === "readFailed" &&
              preset === "content-factory"
            ? (
              <Button
                variant="secondary"
                disabled={start.isPending}
                onClick={() => {
                  setPresetRefusal(null);
                  start.mutate();
                }}
              >
                {translate("issues.start.refused.tryAgain" as never)}
              </Button>
            )
            : null}
          <p className="text-xs text-muted-foreground">
            {preset === "content-factory"
              ? translate("issues.start.workflowContentFactory" as never, {
                number: number ?? "",
                repository,
              })
              : sourcePreset === null
              ? translate("issues.start.workflowUnsetHelp" as never, {
                repository,
              })
              : translate("issues.start.workflowHelp" as never, {
                repository,
                workflow: presetCopy(translate, sourcePreset).title,
              })}
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={start.isPending}
            onClick={onClose}
          >
            {translate("core.actions.cancel" as never)}
          </Button>
          <Button
            disabled={start.isPending || presetsLoading ||
              policyRevision === null}
            aria-busy={start.isPending || presetsLoading || undefined}
            onClick={async () => {
              if (preset === null) {
                setAttempts((count) => count + 1);
                return;
              }
              const missing = preset === "content-factory" && presets.isError
                ? agentsMissing(
                  (await presets.refetch()).data?.items.find((item) =>
                    item.id === preset
                  )?.availability,
                )
                : needsDefaultAgents;
              if (missing) {
                setAgentsTried(true);
                setAttempts((count) => count + 1);
                return;
              }
              setPresetRefusal(null);
              start.mutate();
            }}
          >
            {translate(
              (plan
                ? "issues.start.confirmPlan"
                : "issues.start.confirm") as never,
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
