import { type ReactNode, useEffect, useState } from "react";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { BakeryApiClient } from "../../api/client.ts";
import { ApiProvider } from "../../api/context.tsx";
import {
  QueryScopeProvider,
  useQueryScopeController,
} from "../../app/query-scope-context.tsx";
import { I18nProvider } from "../../i18n/I18nProvider.tsx";
import { STORY_ORGANIZATION_ID } from "./check-hosts-story-data.ts";

function ScopedOrganization({ children }: { readonly children: ReactNode }) {
  const controller = useQueryScopeController();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    controller.setIdentity(STORY_ORGANIZATION_ID);
    setReady(true);
  }, [controller]);
  return ready ? children : null;
}

export function CheckHostsStoryFrame(
  { api, children, online = true }: Readonly<{
    api: BakeryApiClient;
    children: ReactNode;
    online?: boolean;
  }>,
) {
  const [queryClient] = useState(() =>
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false },
      },
    })
  );
  useEffect(() => {
    onlineManager.setOnline(online);
    return () => onlineManager.setOnline(true);
  }, [online]);
  return (
    <I18nProvider>
      <QueryClientProvider client={queryClient}>
        <QueryScopeProvider queryClient={queryClient}>
          <ApiProvider client={api}>
            <ScopedOrganization>{children}</ScopedOrganization>
          </ApiProvider>
        </QueryScopeProvider>
      </QueryClientProvider>
    </I18nProvider>
  );
}
