import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon, XIcon } from "lucide-react";
import { FormField, fieldDescription } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice } from "../task-conversation/Notice.tsx";
import type { WorkflowDefinitionResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  asyncKindForError,
  failureStatus,
  problemExistingResourceId,
  problemReason,
} from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { clip, NAME_LIMIT, uniqueSlug } from "./copy-workflow.ts";
import { outcomeUnknown } from "./use-create-draft.ts";
import { useOrganizationInSentence } from "./useOrganizationName.ts";

type Intent = {
  readonly signature: string;
  readonly key: string;
  readonly slug: string;
};

type Refusal =
  | { readonly kind: "exists"; readonly copyId: string }
  | {
    readonly kind:
      | "nameTaken"
      | "nameRejected"
      | "changed"
      | "forbidden"
      | "offline"
      | "failed";
  };

function refusalOf(error: unknown): Refusal {
  const reason = problemReason(error);
  const copyId = problemExistingResourceId(error);
  if (reason === "workflow_copy_exists" && copyId !== null) {
    return { kind: "exists", copyId };
  }
  if (asyncKindForError(error) === "offline") return { kind: "offline" };
  switch (failureStatus(error)) {
    case 403:
      return { kind: "forbidden" };
    case 409:
      return { kind: reason === null ? "nameTaken" : "failed" };
    case 412:
      return { kind: "changed" };
    case 422:
      return { kind: "nameRejected" };
    default:
      return { kind: "failed" };
  }
}

export function SaveToLibraryDialog(
  { onClose, takenSlugs, versionId, workflow }: {
    readonly workflow: WorkflowDefinitionResponse;
    readonly versionId: string;
    readonly takenSlugs: ReadonlySet<string>;
    readonly onClose: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const organization = useOrganizationInSentence();
  const [name, setName] = useState(clip(workflow.name, NAME_LIMIT));
  const [tried, setTried] = useState(false);
  const intent = useRef<Intent | null>(null);
  const reread = () =>
    queryClient.invalidateQueries({ queryKey: ["protected"] });

  const save = useMutation({
    mutationKey: ["workflowListings.create"],
    networkMode: "always",
    mutationFn: async (wanted: string) => {
      const signature = JSON.stringify([versionId, wanted, workflow.version]);
      if (intent.current?.signature !== signature) {
        intent.current = {
          signature,
          key: crypto.randomUUID(),
          slug: uniqueSlug(wanted, takenSlugs),
        };
      }
      const saved = await api.createWorkflowListing({
        organizationId: scope.organizationId as string,
        workflowId: workflow.id,
        version: workflow.version,
        input: { versionId, name: wanted, slug: intent.current.slug },
        idempotencyKey: intent.current.key,
      });
      if (!saved.ok) {
        if (!outcomeUnknown(saved.error)) intent.current = null;
        throw saved.error;
      }
    },
    onSuccess: async () => {
      await reread();
      onClose();
    },
    onError: (error) => {
      if (!outcomeUnknown(error)) void reread();
    },
  });

  const empty = name.trim() === "";
  const refusal = save.error === null ? null : refusalOf(save.error);
  const nameRefused = refusal?.kind === "nameTaken" ||
    refusal?.kind === "nameRejected";

  const nameError = tried && empty
    ? translate("library.workflow.editor.unlisted.dialog.nameEmpty")
    : nameRefused
    ? translate(`library.draft.${refusal.kind}` as never)
    : undefined;
  const closeIfIdle = (next: boolean) => {
    if (!next && !save.isPending) onClose();
  };

  return (
    <Dialog open onOpenChange={closeIfIdle}>
      <DialogContent
        aria-busy={save.isPending || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        showCloseButton={false}
      >
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <DialogTitle>
            {translate("library.workflow.editor.unlisted.dialog.title")}
          </DialogTitle>
          <Button
            aria-label={translate("core.actions.close")}
            disabled={save.isPending}
            onClick={() => closeIfIdle(false)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogHeader>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setTried(true);
            if (!empty) save.mutate(name.trim());
          }}
        >
          <div className="flex flex-col gap-4">
            <FormField
              label={translate("library.workflow.editor.unlisted.dialog.name")}
              htmlFor="workflow-library-name"
              required
              error={nameError}
            >
              <Input
                aria-describedby={fieldDescription(
                  "workflow-library-name",
                  nameError,
                  undefined,
                )}
                id="workflow-library-name"
                name="name"
                type="text"
                autoComplete="off"
                value={name}
                disabled={refusal?.kind === "exists"}
                aria-invalid={(tried && empty) || nameRefused || undefined}
                onChange={(event) => {
                  setName(clip(event.currentTarget.value, NAME_LIMIT));
                  if (nameRefused) save.reset();
                }}
              />
            </FormField>
            <p className="text-sm text-foreground/70">
              {translate("library.workflow.editor.unlisted.dialog.body", {
                organization,
              })}
            </p>
            {refusal === null || nameRefused
              ? null
              : refusal.kind === "exists"
              ? (
                <Notice tone="information" role="status">
                  <span className="flex flex-col gap-2">
                    <span>
                      {translate("library.workflow.editor.unlisted.saved")}
                    </span>
                    <RouterLink
                      to="/library/workflows/$workflowId"
                      params={{ workflowId: refusal.copyId }}
                    >
                      {translate("library.workflow.editor.unlisted.openSaved")}
                    </RouterLink>
                  </span>
                </Notice>
              )
              : (
                <Notice tone="error" role="alert">
                  {translate(
                    `library.workflow.editor.unlisted.failure.${refusal.kind}` as never,
                  )}
                </Notice>
              )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={save.isPending}
                onClick={onClose}
              >
                {translate("core.actions.cancel")}
              </Button>
              {refusal?.kind === "exists" ? null : (
                <Button
                  type="submit"
                  aria-busy={save.isPending || undefined}
                  disabled={save.isPending}
                >
                  {save.isPending
                    ? (
                      <Loader2Icon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {translate("library.workflow.editor.unlisted.dialog.submit")}
                </Button>
              )}
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
