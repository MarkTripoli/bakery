import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import { organizationsListQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { isOwnFolder } from "./files-state.ts";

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
    return admin ? ["restore", "purge"] : ["restore"];
  }
  const changeable = CHANGEABLE_POLICIES.has(item.policy) &&
    item.parentId !== null && !isOwnFolder(item) && item.runFolder === null;
  return changeable ? ["rename", "move", "delete"] : [];
}

function entryRef(item: Entry): { id: string; version: number } {
  return { id: item.id, version: item.version ?? 1 };
}

export type NameProblem = "empty" | "slash" | null;

export function nameProblem(name: string): NameProblem {
  const trimmed = name.trim();
  if (trimmed === "" || trimmed === "." || trimmed === "..") return "empty";
  if (trimmed.includes("/")) return "slash";
  return null;
}

export function folderPathProblem(path: string): "empty" | "relative" | null {
  const trimmed = path.trim();
  if (trimmed === "") return "empty";
  if (!trimmed.startsWith("/")) return "relative";
  return null;
}

export type ChangeFailure =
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
  if (error.kind !== "problem") return "failed";
  const { problem } = error;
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
    const result = await api.files.restore(organizationId, entryRef(item));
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
    const result = await api.files.trash(organizationId, entryRef(item));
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
    ? parentPathOf(editing.item.path) || "/"
    : "";
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const fieldProblem = (): string | null => {
    if (editing.kind === "purge") return null;
    if (editing.kind === "move") {
      const path = folderPathProblem(value);
      return path === null
        ? null
        : translate(`files.change.error.path.${path}`);
    }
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
      : `${typed.replace(/\/+$/, "")}/${editing.item.name}`;
    const result = await api.files.move(
      organizationId,
      entryRef(editing.item),
      destination,
    );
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
          folder: typed,
        }),
        left: editing.item,
      };
  };

  const title = editing.kind === "newFolder"
    ? translate("files.change.newFolderTitle", { folder: editing.label })
    : translate(`files.change.${editing.kind}Title`, { name: editing.label });
  const submitLabel = translate(`files.change.${editing.kind}Submit`);
  const fieldLabel = editing.kind === "move"
    ? translate("files.change.folderLabel")
    : translate("files.change.nameLabel");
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
          {editing.kind === "purge" ? null : (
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
              disabled={busy}
            >
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
