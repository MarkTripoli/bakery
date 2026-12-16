import { useId, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { fieldDescription, FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArtifactAlertDialog, ArtifactNotice } from "../ArtifactPublish.tsx";
import type { RepositoryResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { NAME_LIMIT } from "./repository-state.ts";
import { useEditRepository } from "./use-edit-repository.ts";

/**
 * Change a repository's default branch (design-ux, #65 slice 3). Save stays
 * disabled until the branch differs from the one loaded; an empty branch says
 * what to enter, and a version that moved says so with a way to reload. The
 * name is not editable: the page title is the GitHub owner/name, and Bakery
 * does not rename the repository on GitHub.
 */
export function EditRepositoryDialog(
  { onClose, onSaved, repository }: {
    readonly repository: RepositoryResponse;
    readonly onClose: () => void;
    readonly onSaved: () => void;
  },
) {
  const { translate } = useI18n();
  const id = useId();
  const change = useEditRepository(repository);
  const [branch, setBranch] = useState(repository.defaultBranch);
  const [tried, setTried] = useState(false);
  const branchError = branch.trim() === ""
    ? "empty"
    : branch.trim().length > NAME_LIMIT
    ? "tooLong"
    : null;
  const changed = branch.trim() !== repository.defaultBranch;
  const pending = change.pending;
  const branchHint = translate("projects.repository.edit.branchHelp" as never);
  const branchMessage = tried && branchError !== null
    ? translate(
      (branchError === "empty"
        ? "projects.repository.edit.branchEmpty"
        : "projects.repository.settings.branchesTooLong") as never,
    )
    : undefined;
  const save = () => {
    setTried(true);
    if (branchError === "tooLong") {
      globalThis.document.getElementById(`${id}-branch`)?.focus();
    }
    if (branchError !== null || !changed || pending) return;
    void change.run({ defaultBranch: branch.trim() }).then((done) => {
      if (done) onSaved();
    });
  };
  return (
    <ArtifactAlertDialog
      open
      onOpenChange={(open) => !open && !pending && onClose()}
      busy={pending}
      title={translate("projects.repository.edit.title" as never)}
      cancelAction={
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onClose}
        >
          {translate("core.actions.cancel" as never)}
        </Button>
      }
      confirmAction={
        <Button
          type="button"
          disabled={!changed || pending}
          aria-busy={pending || undefined}
          onClick={save}
        >
          {pending
            ? <Loader2Icon aria-hidden="true" className="animate-spin" />
            : null}
          {translate(
            (pending
              ? "projects.repository.edit.saving"
              : "projects.repository.edit.save") as never,
          )}
        </Button>
      }
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="flex flex-col gap-4">
          <FormField
            label={translate("projects.repository.edit.branch" as never)}
            htmlFor={`${id}-branch`}
            required
            hint={branchHint}
            error={branchMessage}
          >
            <Input
              id={`${id}-branch`}
              name="defaultBranch"
              type="text"
              autoComplete="off"
              value={branch}
              aria-describedby={fieldDescription(
                `${id}-branch`,
                branchMessage,
                branchHint,
              )}
              aria-invalid={tried && branchError !== null || undefined}
              aria-required="true"
              onChange={(event) => setBranch(event.currentTarget.value)}
            />
          </FormField>
          {change.failure === "conflict"
            ? (
              <ArtifactNotice
                tone="warning"
                action={
                  <Button type="button" variant="ghost" onClick={change.reload}>
                    {translate("projects.repository.edit.reload" as never)}
                  </Button>
                }
              >
                {translate("projects.repository.edit.changed" as never)}
              </ArtifactNotice>
            )
            : change.failure !== null
            ? (
              <ArtifactNotice tone="error">
                {translate(
                  `projects.list.failure.${change.failure}` as never,
                )}
              </ArtifactNotice>
            )
            : null}
        </div>
      </form>
    </ArtifactAlertDialog>
  );
}
