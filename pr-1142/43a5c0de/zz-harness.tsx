import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as UI from "@bakery/ui";
import { createBakeryApiClient, type SkillResponse } from "./api/client.ts";
import { ApiProvider, useBakeryApi } from "./api/context.tsx";
import { skillQueryOptions } from "./api/query.ts";
import { createReportedQueryClient } from "./app/query-client.ts";
import { QueryScopeProvider, useProtectedScope, useQueryScopeController } from "./app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "./app/restore-organization.ts";
import { SessionProvider, useSessionController } from "./app/session-context.tsx";
import { I18nProvider, useI18n } from "./i18n/I18nProvider.tsx";
import { useSkillActions } from "./pages/library/SkillActions.tsx";

const queryClient = createReportedQueryClient(() => {});
const apiClient = createBakeryApiClient();

function Restore() {
  useRestoreOrganizationScope();
  return null;
}

function Actions({ skill }: { readonly skill: SkillResponse }) {
  const { actions, below } = useSkillActions(skill);
  return <UI.Stack gap="standard">{actions}{below}</UI.Stack>;
}

function Harness() {
  const session = useSessionController();
  useEffect(() => {
    void session.refresh();
  }, [session]);
  const controller = useQueryScopeController();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const read = useQuery(skillQueryOptions(api, scope, new URLSearchParams(location.search).get("skill")!));
  const [skill, setSkill] = useState<SkillResponse>();
  useEffect(() => {
    if (read.data) setSkill(read.data);
  }, [read.data]);
  useEffect(() => {
    Object.assign(globalThis, { dropOrganization: () => void controller.setIdentity(null) });
  }, [controller]);
  return skill === undefined ? <Restore /> : <Actions skill={skill} />;
}

const router = createRouter({ routeTree: createRootRoute({ component: Harness }) });

function Application() {
  const { direction, locale } = useI18n();
  return (
    <UI.ThemeProvider direction={direction} locale={locale}>
      <QueryClientProvider client={queryClient}>
        <QueryScopeProvider queryClient={queryClient}>
          <ApiProvider client={apiClient}>
            <SessionProvider api={apiClient}>
              <RouterProvider router={router} />
            </SessionProvider>
          </ApiProvider>
        </QueryScopeProvider>
      </QueryClientProvider>
    </UI.ThemeProvider>
  );
}

createRoot(document.getElementById("root")!).render(<I18nProvider><Application /></I18nProvider>);
