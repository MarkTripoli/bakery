import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import { workersListQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { ExternalLinkIcon } from "lucide-react";
import { InlineRouterLink } from "../../app/router-link.tsx";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { machineBadge } from "../machine-state.ts";
import { Notice } from "../task-conversation/Notice.tsx";
import { LINK_SLOT, withLink } from "../with-link.tsx";

export function useNoMachine(): boolean {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const machines = useQuery({
    ...workersListQueryOptions(api, scope, { limit: 100 }),
    enabled: scope.organizationId !== null,
  });
  return machines.data !== undefined &&
    machines.data.items.every((machine) => machineBadge(machine) === "retired");
}

export function NoMachineBanner() {
  const { translate: t } = useI18n();
  return (
    <Notice tone="warning" data-ui-region="no-machine">
      {withLink(
        t("tasks.startRun.noMachine", { machines: LINK_SLOT }),
        <InlineRouterLink
          to="/machines/new"
          search={{ finish: undefined }}
          {...IN_NEW_TAB}
          rel="noopener noreferrer"
        >
          {t("tasks.startRun.addMachine")}
          <ExternalLinkIcon
            aria-hidden="true"
            className="ml-0.5 inline size-3.5"
          />
          <OpensInNewTab />
        </InlineRouterLink>,
      )}
    </Notice>
  );
}
