import { type ReactNode, useId, useState } from "react";
import { XIcon } from "lucide-react";
import { FormField, fieldDescription } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  type DraftFile,
  isScript,
  pathProblem,
  SKILL_FILE_NAME_LIMIT,
} from "./skill-draft-state.ts";

type Common = {
  readonly files: readonly DraftFile[];
  readonly busy: boolean;
  readonly onClose: () => void;
};

function problemText(
  translate: ReturnType<typeof useI18n>["translate"],
  problem: ReturnType<typeof pathProblem>,
): string | undefined {
  return problem === null
    ? undefined
    : translate(`library.skills.editor.path.${problem}` as never);
}

function FileDialog(
  { busy, children, onClose, title }: {
    readonly busy: boolean;
    readonly children: ReactNode;
    readonly onClose: () => void;
    readonly title: ReactNode;
  },
) {
  const { translate } = useI18n();
  const closeIfIdle = (next: boolean) => {
    if (!next && !busy) onClose();
  };
  return (
    <Dialog open onOpenChange={closeIfIdle}>
      <DialogContent
        aria-busy={busy || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        showCloseButton={false}
      >
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <DialogTitle>{title}</DialogTitle>
          <Button
            aria-label={translate("core.actions.close")}
            disabled={busy}
            onClick={() => closeIfIdle(false)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function AddFileDialog(
  { files, busy, onClose, onAdd, onUpload, suggestion }: Common & {
    readonly suggestion: string;
    readonly onAdd: (path: string, runnable: boolean) => void;
    readonly onUpload: () => void;
  },
) {
  const { translate } = useI18n();
  const [path, setPath] = useState(suggestion);
  const [runnable, setRunnable] = useState(false);
  const runnableId = useId();
  const [tried, setTried] = useState(false);
  const problem = pathProblem(files, path);
  const error = tried ? problemText(translate, problem) : undefined;
  return (
    <FileDialog
      busy={busy}
      onClose={onClose}
      title={translate("library.skills.editor.addFile.title")}
    >
      <form
        noValidate
        data-testid="skill-add-file-form"
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (problem === null) onAdd(path.trim(), runnable);
        }}
      >
        <div className="flex flex-col gap-4">
          <FormField
            label={translate("library.skills.editor.addFile.name")}
            htmlFor="skill-add-file-name"
            hint={translate("library.skills.editor.addFile.hint")}
            required
            error={error}
          >
            <Input
              aria-describedby={fieldDescription(
                "skill-add-file-name",
                error,
                translate("library.skills.editor.addFile.hint"),
              )}
              id="skill-add-file-name"
              name="path"
              type="text"
              autoComplete="off"
              value={path}
              aria-invalid={error !== undefined || undefined}
              onChange={(event) =>
                setPath(
                  event.currentTarget.value.slice(0, SKILL_FILE_NAME_LIMIT + 1),
                )}
            />
          </FormField>
          {isScript(path)
            ? (
              <div className="flex items-center gap-2">
                <Checkbox
                  checked={runnable}
                  id={runnableId}
                  onCheckedChange={(checked) => setRunnable(checked === true)}
                />
                <Label htmlFor={runnableId}>
                  {translate("library.skills.editor.file.runnable")}
                </Label>
              </div>
            )
            : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {translate("core.actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onUpload}
            >
              {translate("library.skills.editor.addFile.upload")}
            </Button>
            <Button type="submit" disabled={busy}>
              {translate("library.skills.editor.addFile.submit")}
            </Button>
          </div>
        </div>
      </form>
    </FileDialog>
  );
}

export function RenameFileDialog(
  { files, file, busy, onClose, onRename }: Common & {
    readonly file: DraftFile;
    readonly onRename: (newPath: string) => void;
  },
) {
  const { translate } = useI18n();
  const [path, setPath] = useState(file.path);
  const [tried, setTried] = useState(false);
  const problem = path.trim() === file.path
    ? null
    : pathProblem(files, path, file.path);
  const error = tried ? problemText(translate, problem) : undefined;
  return (
    <FileDialog
      busy={busy}
      onClose={onClose}
      title={translate("library.skills.editor.rename.title", {
        file: file.path,
      })}
    >
      <form
        noValidate
        data-testid="skill-rename-file-form"
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (problem === null && path.trim() !== file.path) {
            onRename(path.trim());
          }
        }}
      >
        <div className="flex flex-col gap-4">
          <FormField
            label={translate("library.skills.editor.addFile.name")}
            htmlFor="skill-rename-file-name"
            required
            error={error}
          >
            <Input
              aria-describedby={fieldDescription(
                "skill-rename-file-name",
                error,
                undefined,
              )}
              id="skill-rename-file-name"
              name="path"
              type="text"
              autoComplete="off"
              value={path}
              aria-invalid={error !== undefined || undefined}
              onChange={(event) =>
                setPath(
                  event.currentTarget.value.slice(0, SKILL_FILE_NAME_LIMIT + 1),
                )}
            />
          </FormField>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {translate("core.actions.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {translate("library.skills.editor.file.rename")}
            </Button>
          </div>
        </div>
      </form>
    </FileDialog>
  );
}
