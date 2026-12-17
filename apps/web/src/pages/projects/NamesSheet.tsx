import { useEffect, useId, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { fieldDescription, FormField } from "@/components/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StackedRow } from "@/components/ui/data-table";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type {
  RepositoryResponse,
  RoleBindingResponse,
} from "../../api/client.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  changed,
  EMPTY_NAME,
  isActive,
  nameProblem,
  type NameValues,
  refusedOther,
  valuesOf,
} from "./names-state.ts";
import { useRepositoryNames } from "./use-repository-names.ts";

/**
 * Change the names of one repository (design-ux, #65): one form to add a name
 * or edit the one chosen, and the list of names with Edit and Archive or
 * Restore. Nothing is deleted: an archived name can be restored.
 */
export function NamesSheet(
  { repository, names, canManage, onClose }: Readonly<{
    repository: RepositoryResponse;
    names: readonly RoleBindingResponse[];
    canManage: boolean;
    onClose: () => void;
  }>,
) {
  const { translate } = useI18n();
  const id = useId();
  const writes = useRepositoryNames(repository.applicationId, repository.id);
  const [editing, setEditing] = useState<RoleBindingResponse | null>(null);
  const [adding, setAdding] = useState(false);
  const [values, setValues] = useState<NameValues>(EMPTY_NAME);
  const [tried, setTried] = useState(false);

  const problem = nameProblem(values);
  const refused = refusedOther(values);
  const refusedOthers = writes.refusal !== null
    ? writes.refusal
    : tried && refused !== null
    ? { name: refused, kind: "refused" as const, reason: null }
    : null;
  const disabled = !canManage || writes.pending;
  const set = (patch: Partial<NameValues>) =>
    setValues({ ...values, ...patch });
  const reset = () => {
    setAdding(false);
    setEditing(null);
    setValues(EMPTY_NAME);
    setTried(false);
    writes.clearFailure();
  };
  const choose = (binding: RoleBindingResponse) => {
    setEditing(binding);
    setValues(valuesOf(binding));
    setTried(false);
    writes.clearFailure();
  };
  const focusOthers = () =>
    focusAfterPaint(() => globalThis.document.getElementById(`${id}-others`));
  useEffect(() => {
    if (writes.refusal !== null) focusOthers();
  }, [writes.refusal]);
  const submit = async () => {
    setTried(true);
    if (problem !== null || disabled) return;
    if (refused !== null) {
      focusOthers();
      return;
    }
    const saved = editing === null
      ? await writes.add(values)
      : await writes.edit(editing, values);
    if (saved) reset();
  };

  const nameHint = translate(
    "projects.repository.names.form.nameHelp" as never,
  );
  const nameError = writes.failure === "conflict" && editing === null
    ? translate("projects.repository.names.form.used" as never, {
      name: values.name.trim(),
    })
    : tried && problem === "empty"
    ? translate("projects.repository.names.form.empty" as never)
    : tried && problem === "tooLong"
    ? translate("projects.repository.names.form.tooLong" as never)
    : undefined;
  const othersHint = translate(
    "projects.repository.names.form.othersHelp" as never,
  );
  const othersError = refusedOthers === null
    ? undefined
    : refusedOthers.kind === "used"
    ? translate("projects.repository.names.form.used" as never, {
      name: refusedOthers.name,
    })
    : [
      translate("projects.repository.names.form.refused" as never, {
        name: refusedOthers.name,
      }),
      refusedOthers.reason,
    ].filter((part) => part !== null).join(" ");
  const noteHint = translate(
    "projects.repository.names.form.noteHelp" as never,
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !writes.pending && onClose()}
    >
      <DialogContent
        aria-busy={writes.pending || undefined}
        aria-describedby={undefined}
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            {translate("projects.repository.names.sheet" as never)}
          </DialogTitle>
        </DialogHeader>
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
          <p className="text-sm text-muted-foreground">
            {translate("projects.repository.names.intro" as never)}
          </p>
          {!canManage
            ? (
              <ArtifactNotice tone="information">
                {translate("projects.repository.names.adminOnly" as never)}
              </ArtifactNotice>
            )
            : null}
          {writes.failure === null ||
              (writes.failure === "conflict" && editing === null)
            ? null
            : (
              <ArtifactNotice
                tone={writes.failure === "conflict" ? "warning" : "error"}
              >
                <span
                  role={writes.failure === "conflict" ? "alert" : undefined}
                >
                  {translate(
                    `projects.repository.names.failure.${writes.failure}` as never,
                  )}
                </span>
              </ArtifactNotice>
            )}
          {names.length === 0 ? null : (
            <div
              className="flex flex-col gap-2"
              role="list"
              aria-label={translate(
                "projects.repository.names.listLabel" as never,
              )}
            >
              {names.map((binding) => (
                <div key={binding.id} role="listitem">
                  <StackedRow
                    flush
                    data-testid={`name-row-${binding.role}`}
                    title={binding.role}
                    status={isActive(binding)
                      ? undefined
                      : (
                        <Badge variant="secondary">
                          {translate(
                            "projects.repository.names.row.archived" as never,
                          )}
                        </Badge>
                      )}
                  >
                    {binding.alias === null
                      ? null
                      : (
                        <p className="text-sm text-muted-foreground">
                          {translate(
                            "projects.repository.names.also" as never,
                            {
                              others: binding.alias,
                            },
                          )}
                        </p>
                      )}
                    {binding.provenance === null
                      ? null
                      : (
                        <p className="text-sm text-muted-foreground">
                          {binding.provenance}
                        </p>
                      )}
                    <div className="flex flex-wrap items-center gap-2">
                      {isActive(binding)
                        ? (
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={disabled}
                            aria-label={translate(
                              "projects.repository.names.row.edit" as never,
                              { name: binding.role },
                            )}
                            onClick={() => choose(binding)}
                          >
                            {translate(
                              "projects.repository.names.row.editShort" as never,
                            )}
                          </Button>
                        )
                        : null}
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={disabled}
                        aria-label={translate(
                          (isActive(binding)
                            ? "projects.repository.names.row.archive"
                            : "projects.repository.names.row.restore") as never,
                          { name: binding.role },
                        )}
                        onClick={() => void writes.archive(binding)}
                      >
                        {translate(
                          (isActive(binding)
                            ? "projects.repository.names.row.archiveShort"
                            : "projects.repository.names.row.restoreShort") as never,
                        )}
                      </Button>
                    </div>
                  </StackedRow>
                </div>
              ))}
            </div>
          )}
          {canManage && !adding && editing === null
            ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={writes.pending}
                  onClick={() => {
                    writes.clearFailure();
                    setAdding(true);
                  }}
                >
                  {translate("projects.repository.names.add" as never)}
                </Button>
              </div>
            )
            : null}
          {adding || editing !== null
            ? (
              <div className="flex flex-col gap-4" data-testid="names-form">
                <FormField
                  label={translate(
                    "projects.repository.names.form.name" as never,
                  )}
                  htmlFor={`${id}-name`}
                  required
                  hint={nameHint}
                  error={nameError}
                >
                  <Input
                    type="text"
                    id={`${id}-name`}
                    name="name"
                    autoComplete="off"
                    disabled={disabled}
                    aria-describedby={fieldDescription(
                      `${id}-name`,
                      nameError,
                      nameHint,
                    )}
                    aria-invalid={(tried && problem !== null) ||
                      (writes.failure === "conflict" && editing === null) ||
                      undefined}
                    aria-required="true"
                    value={values.name}
                    onChange={(event) =>
                      set({ name: event.currentTarget.value })}
                  />
                </FormField>
                <FormField
                  label={translate(
                    "projects.repository.names.form.others" as never,
                  )}
                  htmlFor={`${id}-others`}
                  hint={othersHint}
                  error={othersError}
                >
                  <Input
                    type="text"
                    id={`${id}-others`}
                    name="others"
                    autoComplete="off"
                    disabled={disabled}
                    aria-describedby={fieldDescription(
                      `${id}-others`,
                      othersError,
                      othersHint,
                    )}
                    aria-invalid={refusedOthers !== null || undefined}
                    value={values.others}
                    onChange={(event) =>
                      set({ others: event.currentTarget.value })}
                  />
                </FormField>
                <FormField
                  label={translate(
                    "projects.repository.names.form.note" as never,
                  )}
                  htmlFor={`${id}-note`}
                  hint={noteHint}
                >
                  <Input
                    type="text"
                    id={`${id}-note`}
                    name="note"
                    autoComplete="off"
                    disabled={disabled}
                    aria-describedby={fieldDescription(
                      `${id}-note`,
                      undefined,
                      noteHint,
                    )}
                    value={values.note}
                    onChange={(event) =>
                      set({ note: event.currentTarget.value })}
                  />
                </FormField>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    disabled={disabled ||
                      (editing !== null && !changed(editing, values))}
                    aria-busy={writes.pending || undefined}
                    onClick={() => void submit()}
                  >
                    {writes.pending
                      ? (
                        <Loader2Icon
                          aria-hidden="true"
                          className="animate-spin"
                        />
                      )
                      : null}
                    {writes.pending
                      ? translate(
                        "projects.repository.names.form.saving" as never,
                      )
                      : translate(
                        (editing === null
                          ? "projects.repository.names.form.add"
                          : "projects.repository.names.form.save") as never,
                      )}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={writes.pending}
                    onClick={reset}
                  >
                    {translate(
                      "projects.repository.names.form.cancel" as never,
                    )}
                  </Button>
                </div>
              </div>
            )
            : null}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={writes.pending}
          >
            {translate("projects.repository.names.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
