import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type {
  WorkflowDefinitionProposalResponse,
  WorkflowValidationInput,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  workflowDefinitionCheckQueryOptions,
  workflowDefinitionProposalsQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { withoutUnboundAgent } from "../library/editor-validation.ts";
import { ProposalCard } from "./ProposalCard.tsx";
import { proposalSteps } from "./proposal-state.ts";
import { useProposalDecisions } from "./useProposalDecisions.ts";

type ProposalSectionProps = Readonly<{
  conversationId: string;
  canDecide: boolean;
  offline: boolean;
  refetchInterval: number | false;
}>;

function ProposalItem(
  { proposal, canDecide, offline, phase, onDecide, onRetry }: Readonly<{
    proposal: WorkflowDefinitionProposalResponse;
    canDecide: boolean;
    offline: boolean;
    phase: Parameters<typeof ProposalCard>[0]["phase"];
    onDecide: (decision: "accept" | "reject") => void;
    onRetry: () => void;
  }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const check = useQuery({
    ...workflowDefinitionCheckQueryOptions(
      api,
      scope,
      proposal.id,
      proposal.digest,
      proposal.definition as WorkflowValidationInput["definition"],
    ),
    enabled: proposal.state === "waiting" && Boolean(scope.organizationId),
  });
  const report = check.data;
  const problems = report === undefined ? 0 : withoutUnboundAgent([
    ...(report.errors ?? []),
    ...(report.warnings ?? []),
  ]).length;
  return (
    <ProposalCard
      proposal={proposal}
      steps={proposalSteps(proposal.definition, t)}
      problems={problems}
      phase={phase}
      mayDecide={canDecide}
      offline={offline}
      onDecide={onDecide}
      onRetry={onRetry}
    />
  );
}

export function ProposalSection(
  { conversationId, canDecide, offline, refetchInterval }: ProposalSectionProps,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const proposals = useQuery({
    ...workflowDefinitionProposalsQueryOptions(api, scope, conversationId),
    enabled: Boolean(scope.organizationId),
    refetchInterval,
  });
  const { phases, decide, retry } = useProposalDecisions(
    scope.organizationId,
  );
  if (proposals.isPending) {
    return (
      <UI.PaneSection data-ui-region="proposals-loading">
        <UI.Skeleton shape="row" />
      </UI.PaneSection>
    );
  }
  if (proposals.isError) {
    return (
      <UI.PaneSection data-ui-region="proposals-error">
        <UI.InlineNotice
          tone="warning"
          action={
            <UI.Button
              variant="outline"
              onClick={() => void proposals.refetch()}
            >
              {t("tasks.conversation.proposal.retry")}
            </UI.Button>
          }
        >
          {t("tasks.conversation.proposal.loadFailed")}
        </UI.InlineNotice>
      </UI.PaneSection>
    );
  }
  return (
    <>
      {proposals.data.items.map((proposal) => (
        <UI.PaneSection key={proposal.id}>
          <ProposalItem
            proposal={proposal}
            canDecide={canDecide}
            offline={offline}
            phase={phases[proposal.id] ?? "idle"}
            onDecide={(decision) =>
              void decide(proposal.id, decision, proposal.version)}
            onRetry={() => retry(proposal.id)}
          />
        </UI.PaneSection>
      ))}
    </>
  );
}
