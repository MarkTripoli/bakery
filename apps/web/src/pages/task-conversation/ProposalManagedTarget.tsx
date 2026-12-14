import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import type { WorkflowDefinitionProposalResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  organizationQueryOptions,
  workflowQueryOptions,
  workflowVersionsQueryOptions,
} from "../../api/query.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import { MakeCopyDialog } from "../library/MakeCopyDialog.tsx";
import { versionSource } from "../library/copy-workflow.ts";
import { Notice } from "./Notice.tsx";
import { invalidateProposals } from "./useProposalDecisions.ts";

export function ProposalManagedTarget(
  { proposal }: Readonly<{ proposal: WorkflowDefinitionProposalResponse }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const { translate: t } = useI18n();
  const offline = useOffline();
  const [copying, setCopying] = useState(false);
  const copyId = proposal.targetCopyWorkflowId ?? null;
  const targetId = proposal.workflowId ?? null;
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canCopy = access.data?.role === "admin";
  const organization = useQuery(organizationQueryOptions(api, scope));
  const organizationName = organization.data?.name ??
    t("tasks.conversation.proposal.locked.organization");
  const existing = useQuery({
    ...workflowQueryOptions(api, scope, copyId ?? ""),
    enabled: copyId !== null && Boolean(scope.organizationId),
  });
  const needsSource = copyId === null && canCopy && targetId !== null;
  const source = useQuery({
    ...workflowQueryOptions(api, scope, targetId ?? ""),
    enabled: needsSource && Boolean(scope.organizationId),
  });
  const versions = useQuery({
    ...workflowVersionsQueryOptions(api, scope, targetId ?? ""),
    enabled: needsSource && Boolean(scope.organizationId),
  });
  const version =
    versions.data?.items.find((row) => row.status === "published") ??
      versions.data?.items[0];

  if (copyId !== null) {
    return (
      <Notice tone="information">
        <div className="flex flex-col items-start gap-2">
          <p>
            {existing.data === undefined
              ? t("tasks.conversation.proposal.locked.hasCopyLoading", {
                organization: organizationName,
              })
              : t("tasks.conversation.proposal.locked.hasCopy", {
                organization: organizationName,
                copy: existing.data.name,
              })}
          </p>
          <RouterLink
            to="/library/workflows/$workflowId"
            params={{ workflowId: copyId }}
            {...IN_NEW_TAB}
          >
            {t("tasks.conversation.proposal.locked.openCopy")}
            <OpensInNewTab />
          </RouterLink>
        </div>
      </Notice>
    );
  }
  if (!canCopy) {
    return (
      <Notice tone="information">
        {t("library.builtIn.page.memberNotice")}
      </Notice>
    );
  }
  const failed = source.isError || versions.isError;
  const sourceUnread = offline && needsSource && !failed &&
    (source.isPending || versions.isPending);
  return (
    <>
      <Notice
        tone={failed ? "error" : "warning"}
        action={sourceUnread ? <OfflineRead /> : (
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:h-11"
            disabled={!failed && (source.data === undefined ||
              version === undefined)}
            aria-busy={!failed && (source.isPending || versions.isPending) ||
              undefined}
            onClick={() => {
              if (failed) {
                void source.refetch();
                void versions.refetch();
                return;
              }
              setCopying(true);
            }}
          >
            {failed
              ? t("tasks.conversation.proposal.retry")
              : t("tasks.conversation.proposal.locked.copy")}
          </Button>
        )}
      >
        {failed
          ? t("tasks.conversation.proposal.locked.loadFailed")
          : t("tasks.conversation.proposal.locked.notice", {
            name: source.data?.name ?? proposal.name,
            organization: organizationName,
          })}
      </Notice>
      {copying && source.data !== undefined && version !== undefined
        ? (
          <MakeCopyDialog
            source={versionSource(source.data, version)}
            onClose={() => setCopying(false)}
            onMade={() => {
              setCopying(false);
              void invalidateProposals(cache, scope.organizationId);
            }}
          />
        )
        : null}
    </>
  );
}
