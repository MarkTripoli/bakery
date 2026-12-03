import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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

  return (
    <UI.Dialog
      open
      onOpenChange={(next) => !next && !save.isPending && onClose()}
      state={save.isPending ? "submitting" : "open"}
      title={translate("library.workflow.editor.unlisted.dialog.title")}
      variant="form"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (!empty) save.mutate(name.trim());
        }}
      >
        <UI.Stack gap="standard">
          <UI.Field
            label={translate("library.workflow.editor.unlisted.dialog.name")}
            htmlFor="workflow-library-name"
            required
            error={tried && empty
              ? translate("library.workflow.editor.unlisted.dialog.nameEmpty")
              : nameRefused
              ? translate(`library.draft.${refusal.kind}` as never)
              : undefined}
          >
            <UI.TextInput
              id="workflow-library-name"
              name="name"
              type="text"
              autoComplete="off"
              value={name}
              disabled={refusal?.kind === "exists"}
              invalid={(tried && empty) || nameRefused || undefined}
              onChange={(value) => {
                setName(clip(value, NAME_LIMIT));
                if (nameRefused) save.reset();
              }}
            />
          </UI.Field>
          <UI.Text variant="muted">
            {translate("library.workflow.editor.unlisted.dialog.body", {
              organization,
            })}
          </UI.Text>
          {refusal === null || nameRefused
            ? null
            : refusal.kind === "exists"
            ? (
              <UI.InlineNotice tone="information" role="status">
                <UI.Stack gap="compact">
                  <UI.Text>
                    {translate("library.workflow.editor.unlisted.saved")}
                  </UI.Text>
                  <RouterLink
                    to="/library/workflows/$workflowId"
                    params={{ workflowId: refusal.copyId }}
                  >
                    {translate("library.workflow.editor.unlisted.openSaved")}
                  </RouterLink>
                </UI.Stack>
              </UI.InlineNotice>
            )
            : (
              <UI.InlineNotice tone="error" role="alert">
                {translate(
                  `library.workflow.editor.unlisted.failure.${refusal.kind}` as never,
                )}
              </UI.InlineNotice>
            )}
          <UI.Inline gap="compact">
            <UI.Button
              variant="secondary"
              disabled={save.isPending}
              onClick={onClose}
            >
              {translate("core.actions.cancel")}
            </UI.Button>
            {refusal?.kind === "exists" ? null : (
              <UI.Button
                type="submit"
                variant="primary"
                loading={save.isPending}
              >
                {translate("library.workflow.editor.unlisted.dialog.submit")}
              </UI.Button>
            )}
          </UI.Inline>
        </UI.Stack>
      </form>
    </UI.Dialog>
  );
}
