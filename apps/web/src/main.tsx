import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tailwind.css";
import "./styles/base.css";
import { loadAppFonts } from "./app/fonts.ts";
import { ThemeProvider } from "./app/theme-provider.tsx";
import { createBakeryApiClient } from "./api/client.ts";
import { ApiProvider } from "./api/context.tsx";
import { ServerPresentation } from "./app/server-presentation.tsx";
import { QueryScopeProvider } from "./app/query-scope-context.tsx";
import {
  SessionProvider,
  useSessionController,
} from "./app/session-context.tsx";
import { I18nProvider, useI18n } from "./i18n/I18nProvider.tsx";
import { router } from "./router.tsx";
import { RouteTitle } from "./shell/route-title.tsx";
import { createReportedQueryClient } from "./app/query-client.ts";
import { rememberLinkedOrganization } from "./app/organization-selection.ts";
import {
  initializeBrowserMonitoring,
  reportApplicationError,
} from "./telemetry.ts";

rememberLinkedOrganization(globalThis.location.search);

const queryClient = createReportedQueryClient((failure) =>
  reportApplicationError(failure.error, {
    source: failure.source,
    operation: failure.operation,
  })
);
const apiClient = createBakeryApiClient();

/** Reads the session singleton the tree just created and hands it to the router. */
function RoutedApplication() {
  const session = useSessionController();
  return (
    <RouterProvider router={router} context={{ api: apiClient, session }} />
  );
}

function Application() {
  const { direction, locale } = useI18n();
  return (
    <ThemeProvider direction={direction} locale={locale}>
      <QueryClientProvider client={queryClient}>
        <QueryScopeProvider queryClient={queryClient}>
          <ApiProvider client={apiClient}>
            <SessionProvider api={apiClient}>
              <ServerPresentation />
              <RoutedApplication />
              <RouteTitle router={router} />
            </SessionProvider>
          </ApiProvider>
        </QueryScopeProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

loadAppFonts();

createRoot(
  document.getElementById("root")!,
  initializeBrowserMonitoring(router),
).render(
  <StrictMode>
    <I18nProvider>
      <Application />
    </I18nProvider>
  </StrictMode>,
);
