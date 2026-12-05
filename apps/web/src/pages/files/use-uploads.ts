import {
  onlineManager,
  type QueryClient,
  useQueryClient,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import type { BakeryApiClient } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  useProtectedScope,
  useQueryScopeController,
} from "../../app/query-scope-context.tsx";
import type {
  ProtectedScope,
  QueryScopeController,
} from "../../app/query-scope.ts";
import { type Connection, type Upload, Uploads } from "./uploads.ts";

const connection: Connection = {
  online: () => onlineManager.isOnline(),
  watch: (changed) => onlineManager.subscribe(changed),
};

export function attachmentUploads(
  files: BakeryApiClient["files"],
  organizationId: string,
): Uploads {
  return new Uploads({ files, organizationId, connection, saved: () => {} });
}

const stores = new WeakMap<
  QueryScopeController,
  { readonly scope: ProtectedScope; readonly uploads: Uploads }
>();

function warnBeforeLeaving(uploads: Uploads): void {
  let warning = false;
  const warn = (event: BeforeUnloadEvent) => event.preventDefault();
  uploads.subscribe(() => {
    const needed = uploads.unsaved();
    if (needed === warning) return;
    warning = needed;
    if (needed) globalThis.addEventListener("beforeunload", warn);
    else globalThis.removeEventListener("beforeunload", warn);
  });
}

function uploadsFor(
  api: BakeryApiClient,
  controller: QueryScopeController,
  queryClient: QueryClient,
  scope: ProtectedScope,
  organizationId: string,
): Uploads {
  const held = stores.get(controller);
  if (held?.scope === scope) return held.uploads;
  held?.uploads.close();
  const uploads = new Uploads({
    files: api.files,
    organizationId,
    connection,
    saved: () =>
      void queryClient.invalidateQueries({
        predicate: ({ queryKey }) => String(queryKey[3]).startsWith("storage"),
      }),
  });
  warnBeforeLeaving(uploads);
  const unwatch = controller.subscribe(() => {
    if (controller.getSnapshot() === scope) return;
    unwatch();
    uploads.close();
  });
  stores.set(controller, { scope, uploads });
  return uploads;
}

const NONE: readonly Upload[] = [];
const nothing = () => () => {};
const none = () => NONE;

export function useUploads(): {
  readonly uploads: Uploads | null;
  readonly list: readonly Upload[];
} {
  const api = useBakeryApi();
  const controller = useQueryScopeController();
  const queryClient = useQueryClient();
  const scope = useProtectedScope();
  const uploads = scope.organizationId === null ? null : uploadsFor(
    api,
    controller,
    queryClient,
    scope,
    scope.organizationId,
  );
  const list = useSyncExternalStore(
    uploads?.subscribe ?? nothing,
    uploads?.snapshot ?? none,
  );
  return { uploads, list };
}
