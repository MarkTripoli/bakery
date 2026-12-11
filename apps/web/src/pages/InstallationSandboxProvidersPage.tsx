import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import { sandboxProvidersQueryOptions } from "../api/query.ts";
import { asyncKindForError } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { InstallationSandboxProvidersScreen } from "../screens/InstallationSandboxProvidersScreen.tsx";
import {
  addableChoices,
  choicesOf,
  providersOf,
} from "../screens/sandbox/sandbox-display.ts";

export function InstallationSandboxProvidersPage() {
  const navigate = useNavigate();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const read = useQuery(sandboxProvidersQueryOptions(api, scope));
  const providers = read.data === undefined ? [] : providersOf(read.data);
  const choices = read.data === undefined ? [] : choicesOf(read.data);
  const state = read.isPending
    ? "loading"
    : read.isError
    ? asyncKindForError(read.error) === "forbidden" ? "notFound" : "error"
    : "ready";
  return (
    <InstallationSandboxProvidersScreen
      canAdd={addableChoices(choices, providers).length > 0}
      onAdd={() => void navigate({ to: "/installation/sandbox-providers/new" })}
      onOpen={(provider) =>
        void navigate({
          to: "/installation/sandbox-providers/$providerId",
          params: { providerId: provider.id },
        })}
      onRetry={() => void read.refetch()}
      providers={providers}
      state={state}
    />
  );
}
