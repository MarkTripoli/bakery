import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { AppToast } from "@/components/app-toast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ApiFailure, StorageFolderItem } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  organizationsListQueryOptions,
  storageFolderChainQueryOptions,
  storageFolderEntriesQueryOptions,
  storageRootsQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { isOwnFolder, rootNameKey } from "./files-state.ts";

export type EntryAction = "rename" | "move" | "delete" | "restore" | "purge";

type Entry = Pick<
  StorageFolderItem,
  | "id"
  | "name"
  | "path"
  | "kind"
  | "policy"
  | "parentId"
  | "version"
  | "runFolder"
>;

const CHANGEABLE_POLICIES: ReadonlySet<StorageFolderItem["policy"]> = new Set([
  "working",
  "personal",
  "scratch",
]);

export function inTrash(path: string): boolean {
  return path.startsWith("/trash/");
}

export function parentPathOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

export function entryActions(
  item: Entry,
  admin: boolean,
): readonly EntryAction[] {
  if (inTrash(item.path)) {
    const trashedItself = parentPathOf(item.path) === "/trash";
    if (trashedItself) return admin ? ["restore", "purge"] : ["restore"];
    return admin ? ["purge"] : [];
  }
  const changeable = CHANGEABLE_POLICIES.has(item.policy) &&
    item.parentId !== null && !isOwnFolder(item) && item.runFolder === null;
  return changeable ? ["rename", "move", "delete"] : [];
}

export const DESTRUCTIVE_ACTIONS: ReadonlySet<EntryAction> = new Set([
  "delete",
  "purge",
]);

type EntryRef = { readonly id: string; readonly version: number };

const VERSION_UNKNOWN: ApiFailure = {
  kind: "invalid-response",
  status: 0,
};

function entryRef(item: Entry): EntryRef | null {
  return typeof item.version === "number"
    ? { id: item.id, version: item.version }
    : null;
}

export type NameProblem = "empty" | "slash" | null;

export function nameProblem(name: string): NameProblem {
  const trimmed = name.trim();
  if (trimmed === "" || trimmed === "." || trimmed === "..") return "empty";
  if (trimmed.includes("/")) return "slash";
  return null;
}

export type ChangeFailure =
  | "versionUnknown"
  | "nameTaken"
  | "notFound"
  | "refused"
  | "changed"
  | "parentGone"
  | "adminOnly"
  | "failed";

export function changeFailure(
  error: ApiFailure,
  action: EntryAction | "newFolder",
): ChangeFailure {
  if (error === VERSION_UNKNOWN) return "versionUnknown";
  if (error.kind !== "problem") return "failed";
  const { problem } = error;
  if (
    problem.reason === "entry_trashed" || problem.reason === "entry_not_trashed"
  ) {
    return "changed";
  }
  if (problem.reason === "name_taken") return "nameTaken";
  if (problem.reason === "restore_parent_gone") return "parentGone";
  if (problem.status === 412 || problem.code === "PRECONDITION_FAILED") {
    return "changed";
  }
  if (problem.status === 403) {
    return action === "purge" ? "adminOnly" : "refused";
  }
  if (problem.status === 404) return "notFound";
  if (problem.code === "STORAGE_AREA_REFUSED" || problem.status === 409) {
    return "refused";
  }
  return "failed";
}

type Editing =
  | { readonly kind: "rename"; readonly item: Entry; readonly label: string }
  | { readonly kind: "move"; readonly item: Entry; readonly label: string }
  | { readonly kind: "purge"; readonly item: Entry; readonly label: string }
  | {
    readonly kind: "newFolder";
    readonly folderPath: string;
    readonly label: string;
  };

type Toast = {
  readonly id: number;
  readonly message: string;
  readonly tone: "success" | "error";
  readonly undo?: () => void;
};

export function useFileChanges(
  { onLeft }: { readonly onLeft: (item: Entry) => void },
): {
  readonly admin: boolean;
  readonly act: (item: Entry, label: string, action: EntryAction) => void;
  readonly newFolder: (folderPath: string, label: string) => void;
  readonly view: ReactNode;
} {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const { translate } = useI18n();
  const memberships = useQuery({
    ...organizationsListQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  const admin =
    memberships.data?.items.find((item) => item.id === scope.organizationId)
      ?.role === "admin";
  const [editing, setEditing] = useState<Editing | null>(null);
  const [toast, setToastState] = useState<Toast | null>(null);
  const toastCount = useRef(0);
  const setToast = (next: Omit<Toast, "id"> | null) => {
    toastCount.current += 1;
    setToastState(next === null ? null : { ...next, id: toastCount.current });
  };
  const refresh = () =>
    cache.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === "protected" && queryKey[2] === scope.organizationId,
    });
  const failureText = (failure: ChangeFailure) =>
    translate(`files.change.error.${failure}`);

  const restore = async (item: Entry, label: string) => {
    const organizationId = scope.organizationId;
    if (organizationId === null) return;
    const ref = entryRef(item);
    const result = ref === null
      ? { ok: false as const, error: VERSION_UNKNOWN }
      : await api.files.restore(organizationId, ref);
    void refresh();
    setToast(
      result.ok
        ? {
          tone: "success",
          message: translate("files.change.restored", { name: label }),
        }
        : {
          tone: "error",
          message: failureText(changeFailure(result.error, "restore")),
        },
    );
    if (result.ok) onLeft(item);
  };

  const trash = async (item: Entry, label: string) => {
    const organizationId = scope.organizationId;
    if (organizationId === null) return;
    const ref = entryRef(item);
    const result = ref === null
      ? { ok: false as const, error: VERSION_UNKNOWN }
      : await api.files.trash(organizationId, ref);
    void refresh();
    if (!result.ok) {
      setToast({
        tone: "error",
        message: failureText(changeFailure(result.error, "delete")),
      });
      return;
    }
    onLeft(item);
    const trashed = result.data;
    setToast({
      tone: "success",
      message: translate("files.change.trashed", { name: label }),
      undo: () => {
        setToast(null);
        void restore({ ...item, version: trashed.version }, label);
      },
    });
  };

  const act = (item: Entry, label: string, action: EntryAction) => {
    setToast(null);
    if (action === "delete") void trash(item, label);
    else if (action === "restore") void restore(item, label);
    else setEditing({ kind: action, item, label });
  };

  const view = (
    <>
      {editing === null ? null : (
        <ChangeDialog
          key={editing.kind + ("item" in editing ? editing.item.id : "")}
          editing={editing}
          onClose={() => setEditing(null)}
          onDone={(message, left) => {
            setEditing(null);
            void refresh();
            setToast({ tone: "success", message });
            if (left !== null) onLeft(left);
          }}
        />
      )}
      {toast === null ? null : (
        <AppToast
          key={toast.id}
          data-testid="files-change-toast"
          tone={toast.tone}
          message={toast.message}
          dismissLabel={translate("core.actions.dismiss")}
          onDismiss={() => setToast(null)}
          {...(toast.undo === undefined ? {} : {
            action: {
              label: translate("files.change.undo"),
              onClick: toast.undo,
            },
          })}
        />
      )}
    </>
  );

  return {
    admin,
    act,
    newFolder: (folderPath, label) =>
      setEditing({ kind: "newFolder", folderPath, label }),
    view,
  };
}

function ChangeDialog(
  { editing, onClose, onDone }: {
    readonly editing: Editing;
    readonly onClose: () => void;
    readonly onDone: (message: string, left: Entry | null) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const initial = editing.kind === "rename"
    ? editing.item.name
    : editing.kind === "move"
    ? parentPathOf(editing.item.path)
    : "";
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [destination, setDestination] = useState<StorageFolderItem | null>(
    null,
  );

  const fieldProblem = (): string | null => {
    if (editing.kind === "purge" || editing.kind === "move") return null;
    const name = nameProblem(value);
    return name === null ? null : translate(`files.change.error.name.${name}`);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const organizationId = scope.organizationId;
    if (organizationId === null || busy) return;
    const invalid = fieldProblem();
    if (invalid !== null) {
      setProblem(invalid);
      return;
    }
    setBusy(true);
    setProblem(null);
    const outcome = await run(organizationId);
    setBusy(false);
    if (outcome.ok) {
      onDone(outcome.message, outcome.left);
      return;
    }
    setProblem(
      translate(
        `files.change.error.${changeFailure(outcome.error, editing.kind)}`,
      ),
    );
  };

  const run = async (organizationId: string): Promise<
    | { ok: true; message: string; left: Entry | null }
    | { ok: false; error: ApiFailure }
  > => {
    const typed = value.trim();
    if (editing.kind === "newFolder") {
      const result = await api.files.createFolder(
        organizationId,
        `${editing.folderPath}/${typed}`,
      );
      return result.ok
        ? {
          ok: true,
          message: translate("files.change.created", { name: typed }),
          left: null,
        }
        : result;
    }
    if (editing.kind === "purge") {
      const result = await api.files.purge(organizationId, editing.item.id);
      return result.ok
        ? {
          ok: true,
          message: translate("files.change.purged", { name: editing.label }),
          left: editing.item,
        }
        : result;
    }
    const destination = editing.kind === "rename"
      ? `${parentPathOf(editing.item.path)}/${typed}`
      : `${value}/${editing.item.name}`;
    const ref = entryRef(editing.item);
    if (ref === null) return { ok: false, error: VERSION_UNKNOWN };
    const result = await api.files.move(organizationId, ref, destination);
    if (!result.ok) return result;
    return editing.kind === "rename"
      ? {
        ok: true,
        message: translate("files.change.renamed", { name: typed }),
        left: null,
      }
      : {
        ok: true,
        message: translate("files.change.moved", {
          name: editing.label,
          folder: value,
        }),
        left: editing.item,
      };
  };

  const title = editing.kind === "newFolder"
    ? translate("files.change.newFolderTitle", { folder: editing.label })
    : translate(`files.change.${editing.kind}Title`, { name: editing.label });
  const submitLabel = translate(`files.change.${editing.kind}Submit`);
  const fieldLabel = translate("files.change.nameLabel");
  const moveBlocked = editing.kind === "move" &&
    (destination === null || value === parentPathOf(editing.item.path));
  const help = editing.kind === "move"
    ? translate("files.change.moveHelp")
    : editing.kind === "purge"
    ? translate("files.change.purgeHelp")
    : null;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent data-testid="files-change-dialog" className="sm:max-w-md">
        <form onSubmit={(event) => void submit(event)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {help === null
              ? null
              : <DialogDescription>{help}</DialogDescription>}
          </DialogHeader>
          {editing.kind === "move"
            ? (
              <FolderPicker
                moving={editing.item}
                at={value}
                onAt={(next) => {
                  setValue(next);
                  setProblem(null);
                }}
                onDestination={setDestination}
              />
            )
            : editing.kind === "purge"
            ? null
            : (
              <div className="grid gap-2">
                <Label htmlFor="files-change-field">{fieldLabel}</Label>
                <Input
                  id="files-change-field"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  value={value}
                  aria-invalid={problem !== null}
                  aria-describedby={problem === null
                    ? undefined
                    : "files-change-problem"}
                  onChange={(event) => {
                    setValue(event.target.value);
                    setProblem(null);
                  }}
                />
              </div>
            )}
          {problem === null ? null : (
            <p
              id="files-change-problem"
              role="alert"
              className="text-sm text-destructive"
            >
              {problem}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {translate("files.change.cancel")}
            </Button>
            <Button
              type="submit"
              variant={editing.kind === "purge" ? "destructive" : "default"}
              disabled={busy || moveBlocked}
            >
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FolderPicker(
  { moving, at, onAt, onDestination }: {
    readonly moving: Entry;
    readonly at: string;
    readonly onAt: (path: string) => void;
    readonly onDestination: (folder: StorageFolderItem | null) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const atTop = at === "";
  const roots = useQuery({
    ...storageRootsQueryOptions(api, scope),
    enabled: atTop,
  });
  const chain = useQuery({
    ...storageFolderChainQueryOptions(api, scope, at),
    enabled: !atTop,
  });
  const current = atTop ? null : chain.data?.at(-1) ?? null;
  const entries = useInfiniteQuery({
    ...storageFolderEntriesQueryOptions(api, scope, current?.id ?? ""),
    enabled: current !== null,
  });
  const destination = current !== null && current.canAddFiles === true
    ? current
    : null;
  useEffect(() => onDestination(destination), [destination, onDestination]);
  const source = atTop
    ? roots.data?.items
    : entries.data?.pages.flatMap((page) => page.items);
  const folders = (source ?? []).filter((item) =>
    item.kind === "folder" && !inTrash(item.path) && item.path !== "/trash" &&
    item.path !== moving.path && !item.path.startsWith(`${moving.path}/`)
  );
  const nameOf = (item: StorageFolderItem) => {
    if (isOwnFolder(item)) return translate("files.root.yoursName");
    const designed = item.parentId === null ? rootNameKey(item) : null;
    return designed !== null
      ? translate(designed)
      : item.displayName ?? item.name;
  };
  const failed = atTop ? roots.isError : chain.isError || entries.isError;
  const loading = source === undefined && !failed;
  const hereName = current === null
    ? translate("files.breadcrumb.root")
    : nameOf(current);
  return (
    <div className="grid gap-2" data-testid="files-move-picker">
      <div className="flex items-center gap-2">
        {atTop ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onAt(parentPathOf(at))}
          >
            {translate("files.change.pickerUp")}
          </Button>
        )}
        <span className="text-sm font-medium" data-testid="files-move-here">
          {hereName}
        </span>
      </div>
      <ul
        aria-label={translate("files.change.pickerLabel", { name: hereName })}
        className="grid max-h-64 gap-1 overflow-y-auto rounded-md border p-1"
      >
        {failed
          ? (
            <li role="alert" className="p-2 text-sm text-destructive">
              {translate("files.change.pickerFailed")}
            </li>
          )
          : loading
          ? (
            <li className="p-2 text-sm text-muted-foreground">
              {translate("files.change.pickerLoading")}
            </li>
          )
          : folders.length === 0
          ? (
            <li className="p-2 text-sm text-muted-foreground">
              {translate("files.change.pickerEmpty")}
            </li>
          )
          : folders.map((item) => (
            <li key={item.id}>
              <Button
                type="button"
                variant="ghost"
                className="w-full justify-start"
                onClick={() => onAt(item.path)}
              >
                {nameOf(item)}
              </Button>
            </li>
          ))}
      </ul>
      <p className="text-sm text-muted-foreground" data-testid="files-move-to">
        {destination === null
          ? translate("files.change.pickerNotHere")
          : at === parentPathOf(moving.path)
          ? translate("files.change.pickerAlreadyHere")
          : translate("files.change.pickerDestination", { path: at })}
      </p>
    </div>
  );
}
