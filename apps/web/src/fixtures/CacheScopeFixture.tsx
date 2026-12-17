import { useQuery } from "@tanstack/react-query";
import { DataText } from "@/components/page-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  useProtectedScope,
  useQueryScopeController,
} from "../app/query-scope-context.tsx";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";

const ORGANIZATIONS = [
  { id: "00000000-0000-4000-8000-0000000000a1", name: "Northwind" },
  { id: "00000000-0000-4000-8000-0000000000b2", name: "Contoso" },
] as const;

/**
 * Deterministic specimen for protected cache partitioning: switching
 * organization must bump the session generation and never render the prior
 * tenant's cached value.
 */
export function CacheScopeFixture() {
  const { translate } = useI18n();
  const controller = useQueryScopeController();
  const scope = useProtectedScope();
  const organization = ORGANIZATIONS.find((entry) =>
    entry.id === scope.organizationId
  );
  const cached = useQuery({
    queryKey: protectedQueryKey(scope, "tasks.list", { fixture: true }),
    queryFn: () => `tasks for ${organization?.name ?? "no organization"}`,
    staleTime: Infinity,
  });

  return (
    <div data-testid="synthetic-fixture" className="flex flex-col gap-6">
      <Badge variant="secondary" className="self-start">
        {translate("shell.states.fixtureLabel")}
      </Badge>
      <h1
        tabIndex={-1}
        className="m-0 text-2xl font-semibold tracking-tight text-foreground"
      >
        {translate("shell.states.cacheTitle")}
      </h1>
      <DataText data-testid="cache-scope-generation">
        sessionGeneration={scope.sessionGeneration}
      </DataText>
      <DataText data-testid="cache-scope-value">
        {cached.data ?? "no cached value"}
      </DataText>
      <div className="flex flex-wrap gap-2">
        {ORGANIZATIONS.map((entry) => (
          <Button
            key={entry.id}
            variant="outline"
            data-testid={`switch-organization-${entry.name}`}
            onClick={() => controller.setIdentity(entry.id)}
          >
            {entry.name}
          </Button>
        ))}
      </div>
      <p className="m-0 text-sm text-foreground">
        {translate("shell.states.currentOrganization", {
          organization: organization?.name ?? "none",
        })}
      </p>
    </div>
  );
}
