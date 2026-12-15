import { createContext, type ReactNode, useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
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
import { LoadingArea } from "../../shell/offline-read.tsx";
import { withoutUnboundAgent } from "../library/editor-validation.ts";
import { Notice } from "./Notice.tsx";
import { ProposalCard } from "./ProposalCard.tsx";
import { proposalChanges, proposalSteps } from "./proposal-state.ts";
import { useProposalDecisions } from "./useProposalDecisions.ts";

type ProposalsValue = Readonly<{
  query: ReturnType<typeof useProposalList>;
  decisions: ReturnType<typeof useProposalDecisions>;
  canDecide: boolean;
  offline: boolean;
}>;

const SECTION = "flex min-w-0 flex-col gap-3 px-6 py-5";

const ProposalsContext = createContext<ProposalsValue | null>(null);

function useProposalList(
  conversationId: string,
  refetchInterval: number | false,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  return useQuery({
    ...workflowDefinitionProposalsQueryOptions(api, scope, conversationId),
    enabled: Boolean(scope.organizationId),
    refetchInterval,
  });
}

function useProposals(): ProposalsValue {
  const value = useContext(ProposalsContext);
  if (value === null) {
    throw new Error("Proposals are read inside a ProposalsProvider");
  }
  return value;
}

export function ProposalsProvider(
  { conversationId, canDecide, offline, refetchInterval, children }: Readonly<{
    conversationId: string;
    canDecide: boolean;
    offline: boolean;
    refetchInterval: number | false;
    children: ReactNode;
  }>,
) {
  const scope = useProtectedScope();
  const query = useProposalList(conversationId, refetchInterval);
  const decisions = useProposalDecisions(scope.organizationId);
  return (
    <ProposalsContext.Provider value={{ query, decisions, canDecide, offline }}>
      {children}
    </ProposalsContext.Provider>
  );
}

function ProposalItem(
  { proposal }: Readonly<{ proposal: WorkflowDefinitionProposalResponse }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const { canDecide, offline, decisions } = useProposals();
  const check = useQuery({
    ...workflowDefinitionCheckQueryOptions(
      api,
      scope,
      proposal.id,
      proposal.digest,
      proposal.definition as WorkflowValidationInput["definition"],
    ),
    enabled: proposal.state === "waiting" && !proposal.targetManaged &&
      Boolean(scope.organizationId),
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
      changes={proposalChanges(proposal, t)}
      problems={problems}
      phase={decisions.phases[proposal.id] ?? "idle"}
      mayDecide={canDecide}
      offline={offline}
      onDecide={(decision) =>
        void decisions.decide(proposal.id, decision, proposal.version)}
      onRetry={() => decisions.retry(proposal.id)}
    />
  );
}

export function MessageProposals(
  { messageId }: Readonly<{ messageId: string }>,
) {
  const { query } = useProposals();
  const items =
    query.data?.items.filter((proposal) => proposal.messageId === messageId) ??
      [];
  return (
    <>
      {items.map((proposal) => (
        <div key={proposal.id} data-slot="proposal-section" className={SECTION}>
          <ProposalItem proposal={proposal} />
        </div>
      ))}
    </>
  );
}

export function UnplacedProposals(
  { placedMessageIds, offlineLineShown }: Readonly<{
    placedMessageIds: ReadonlySet<string>;
    offlineLineShown: boolean;
  }>,
) {
  const { translate: t } = useI18n();
  const { query } = useProposals();
  if (query.isPending) {
    return offlineLineShown ? null : (
      <div
        data-slot="proposal-section"
        data-ui-region="proposals-loading"
        className={SECTION}
      >
        <LoadingArea>
          <Skeleton className="h-9 w-full" />
        </LoadingArea>
      </div>
    );
  }
  if (query.data === undefined) {
    return (
      <div
        data-slot="proposal-section"
        data-ui-region="proposals-error"
        className={SECTION}
      >
        <Notice
          tone="warning"
          action={
            <Button
              size="sm"
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={() => void query.refetch()}
            >
              {t("tasks.conversation.proposal.retry")}
            </Button>
          }
        >
          {t("tasks.conversation.proposal.loadFailed")}
        </Notice>
      </div>
    );
  }
  return (
    <>
      {query.data.items.filter((proposal) =>
        !placedMessageIds.has(proposal.messageId)
      ).map((proposal) => (
        <div key={proposal.id} data-slot="proposal-section" className={SECTION}>
          <ProposalItem proposal={proposal} />
        </div>
      ))}
    </>
  );
}
