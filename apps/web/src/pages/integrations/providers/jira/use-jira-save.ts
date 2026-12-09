import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ApiFailure,
  IntegrationConnection,
} from "../../../../api/client.ts";
import { useBakeryApi } from "../../../../api/context.tsx";
import { failureStatus } from "../../../../app/async-state.ts";
import * as organizationSelection from "../../../../app/organization-selection.ts";
import { protectedQueryKey } from "../../../../app/query-scope.ts";
import { useProtectedScope } from "../../../../app/query-scope-context.tsx";
import {
  jiraDetailsOf,
  type JiraFailure,
  jiraFailureOf,
  type JiraValues,
  siteHostOf,
  siteOriginOf,
} from "./model.ts";

export type JiraSaveStatus = "idle" | "checking" | "failed";

export type JiraSaved = {
  readonly host: string;
  readonly connectedAs: string;
};

type Sent =
  | { readonly ok: true; readonly data: IntegrationConnection }
  | { readonly ok: false; readonly error: ApiFailure };

function credentialsOf(values: JiraValues) {
  return {
    site: siteOriginOf(values.site),
    email: values.email.trim(),
    api_token: values.token.trim(),
  };
}

export function useJiraSave() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<JiraSaveStatus>("idle");
  const [failure, setFailure] = useState<JiraFailure | null>(null);
  const busy = useRef(false);
  const organizationId = scope.organizationId ??
    organizationSelection.remembered();

  const refresh = async () => {
    const scopeKey = [
      "protected",
      scope.sessionGeneration,
      scope.organizationId ?? "none",
    ];
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: protectedQueryKey(scope, "integrationConnections.list", {}),
      }),
      queryClient.invalidateQueries({
        queryKey: [...scopeKey, "integrationConnections.get"],
      }),
    ]);
  };

  const run = async (
    host: string,
    send: (organizationId: string) => Promise<Sent>,
  ): Promise<JiraSaved | null> => {
    if (busy.current || organizationId === null) return null;
    busy.current = true;
    setStatus("checking");
    setFailure(null);
    try {
      const result = await send(organizationId);
      if (result.ok) {
        await refresh();
        setStatus("idle");
        return {
          host,
          connectedAs: jiraDetailsOf(result.data).connectedAs ?? host,
        };
      }
      setFailure(
        failureStatus(result.error) === 412
          ? { kind: "saveFailed", fields: [] }
          : jiraFailureOf(result.error),
      );
    } catch {
      setFailure({ kind: "saveFailed", fields: [] });
    } finally {
      busy.current = false;
    }
    setStatus("failed");
    return null;
  };

  const connect = (providerId: string, values: JiraValues) => {
    const host = siteHostOf(values.site);
    return run(host, (id) =>
      api.integrationConnections.create({
        organizationId: id,
        idempotencyKey: crypto.randomUUID(),
        input: {
          providerId,
          name: host,
          settings: {},
          credentials: credentialsOf(values),
        },
      }));
  };

  const replace = (
    connection: Pick<IntegrationConnection, "id" | "version">,
    values: JiraValues,
  ) =>
    run(siteHostOf(values.site), (id) =>
      api.integrationConnections.update({
        organizationId: id,
        id: connection.id,
        version: connection.version,
        idempotencyKey: crypto.randomUUID(),
        input: { credentials: credentialsOf(values) },
      }));

  const reset = () => {
    setStatus("idle");
    setFailure(null);
  };

  return { status, failure, connect, replace, reset };
}
