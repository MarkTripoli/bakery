import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useBakeryApi } from "../api/context.tsx";
import {
  agentDefaultOptionsQueryOptions,
  agentDefaultsQueryOptions,
  organizationsListQueryOptions,
} from "../api/query.ts";
import { useSingleFlightSubmit } from "../app/auth-form.ts";
import {
  asyncKindForConnectivity,
  asyncKindForError,
  failureStatus,
  isConflictFailure,
  isForbiddenFailure,
} from "../app/async-state.ts";
import { useConnectivity } from "../app/connectivity.ts";
import * as organizationSelection from "../app/organization-selection.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useUnsavedChanges } from "../app/unsaved-changes.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type DefaultAgentsOutcome,
  DefaultAgentsScreen,
} from "../screens/DefaultAgentsScreen.tsx";
import type { SecurityAsyncKind } from "../screens/security-async.tsx";
import { OrganizationSectionBreadcrumbs } from "../shell/SettingsShellSlots.tsx";
import {
  agentsByName,
  type DefaultAgentDraft,
  sameDraft,
  savedDraft,
} from "./default-agents/model.ts";

const NOTHING_CHOSEN: DefaultAgentDraft = {
  writer: "",
  reviewer: "",
  answering: "",
};

type Edits = Readonly<{ version: number; draft: DefaultAgentDraft }>;

export function OrganizationDefaultAgentsPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { locale } = useI18n();
  useRestoreOrganizationScope();
  const restoring = organizationSelection.hasRemembered();

  const defaults = useQuery(agentDefaultsQueryOptions(api, scope));
  const agents = useQuery(agentDefaultOptionsQueryOptions(api, scope));
  const memberships = useQuery(organizationsListQueryOptions(api, scope));
  const connectivity = useConnectivity({
    refetch: defaults.refetch,
    refetching: defaults.isFetching,
    dataUpdatedAt: defaults.dataUpdatedAt,
  });
  const [edits, setEdits] = useState<Edits | null>(null);
  const [outcome, setOutcome] = useState<DefaultAgentsOutcome>("idle");
  const intent = useRef<Readonly<{ key: string; edits: Edits }> | null>(null);

  const saved = defaults.data ? savedDraft(defaults.data) : NOTHING_CHOSEN;
  const draft = edits?.draft ?? saved;
  useUnsavedChanges(edits !== null && !sameDraft(edits.draft, saved));

  const discard = () => {
    intent.current = null;
    setEdits(null);
    setOutcome("idle");
  };
  const reload = () => {
    discard();
    void defaults.refetch();
    void agents.refetch();
    void memberships.refetch();
  };

  const submit = async () => {
    if (!defaults.data || scope.organizationId === null) return;
    const sent = edits ?? { version: defaults.data.version, draft: saved };
    if (
      intent.current === null ||
      intent.current.edits.version !== sent.version ||
      !sameDraft(intent.current.edits.draft, sent.draft)
    ) {
      intent.current = { key: crypto.randomUUID(), edits: sent };
    }
    setOutcome("idle");
    const result = await api.agentDefaults.put({
      organizationId: scope.organizationId,
      input: {
        writerAgentId: sent.draft.writer || null,
        reviewerAgentId: sent.draft.reviewer || null,
        answeringAgentId: sent.draft.answering || null,
      },
      version: sent.version,
      idempotencyKey: intent.current.key,
    });
    if (result.ok) {
      queryClient.setQueryData(
        agentDefaultsQueryOptions(api, scope).queryKey,
        result.data,
      );
      discard();
      setOutcome("saved");
      await queryClient.resetQueries({
        predicate: ({ queryKey: key }) =>
          key[0] === "protected" && key[3] === "workflowPresets.list",
      });
      return;
    }
    if (
      isConflictFailure(result.error) || failureStatus(result.error) === 428
    ) {
      await defaults.refetch();
      await agents.refetch();
      discard();
      setOutcome("changed");
      return;
    }
    if (isForbiddenFailure(result.error)) {
      setOutcome("forbidden");
      await memberships.refetch();
      return;
    }
    await agents.refetch();
    setOutcome("failed");
  };
  const [pending, runSubmit] = useSingleFlightSubmit(submit);

  const role = memberships.data?.items.find((item) =>
    item.id === scope.organizationId
  )?.role;
  const reads = [memberships, defaults, agents];
  const failed = reads.find((read) => read.isError && read.data === undefined);
  const async: SecurityAsyncKind | null = scope.organizationId === null
    ? restoring ? "loading" : "empty"
    : role === "guest"
    ? "forbidden"
    : memberships.isPending
    ? "loading"
    : failed
    ? asyncKindForError(failed.error)
    : reads.some((read) => read.data === undefined)
    ? "loading"
    : asyncKindForConnectivity(connectivity);

  return (
    <>
      <OrganizationSectionBreadcrumbs section="shell.navigation.defaultAgents" />
      <DefaultAgentsScreen
        agents={agentsByName(agents.data?.items ?? [], locale)}
        async={async}
        canEdit={role === "admin"}
        defaults={defaults.data}
        draft={draft}
        onCancel={discard}
        onChange={(role, agentId) => {
          if (!defaults.data) return;
          setOutcome("idle");
          setEdits((held) => ({
            version: held?.version ?? defaults.data.version,
            draft: { ...held?.draft ?? saved, [role]: agentId },
          }));
        }}
        onRetry={reload}
        onSave={() => void runSubmit()}
        outcome={outcome}
        pending={pending}
      />
    </>
  );
}
