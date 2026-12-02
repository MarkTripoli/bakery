import { useEffect, useRef, useState } from "react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import { decisionPhase, type ProposalPhase } from "./proposal-state.ts";

type PendingDecision = {
  key: string;
  decision: "accept" | "reject";
  version: number;
};

export function invalidateProposals(
  cache: QueryClient,
  organizationId: string | null,
) {
  return cache.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === "protected" && queryKey[2] === organizationId &&
      (queryKey[3] === "workflowDefinitionProposals.list" ||
        queryKey[3] === "library.workflowVersions"),
  });
}

export function useProposalDecisions(organizationId: string | null) {
  const api = useBakeryApi();
  const cache = useQueryClient();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [phases, setPhases] = useState<Record<string, ProposalPhase>>({});
  const pending = useRef<Record<string, PendingDecision>>({});
  const reread = () => invalidateProposals(cache, organizationId);
  const decide = async (
    id: string,
    decision: "accept" | "reject",
    version: number,
  ) => {
    if (organizationId === null) return;
    const next = pending.current[id] ??
      { key: crypto.randomUUID(), decision, version };
    pending.current[id] = next;
    setPhases((current) => ({ ...current, [id]: "sending" }));
    const result = await api.decideWorkflowDefinitionProposal({
      organizationId,
      proposalId: id,
      decision: next.decision,
      version: next.version,
      idempotencyKey: next.key,
    });
    if (!alive.current) return;
    if (result.ok) {
      delete pending.current[id];
      setPhases((current) => ({ ...current, [id]: "idle" }));
      void reread();
      return;
    }
    const phase = decisionPhase(result.error);
    if (phase !== "unknown") delete pending.current[id];
    setPhases((current) => ({ ...current, [id]: phase }));
    if (phase !== "unknown") void reread();
  };
  const retry = (id: string) => {
    const waiting = pending.current[id];
    if (waiting) void decide(id, waiting.decision, waiting.version);
  };
  return { phases, decide, retry };
}
