import { InfoIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { LibraryListing } from "./use-library-listing.ts";

function unsavedNotice(published: boolean, canSave: boolean) {
  if (published) {
    return canSave
      ? "library.workflow.editor.unlisted.published"
      : "library.workflow.editor.unlisted.member";
  }
  return canSave
    ? "library.workflow.editor.unlisted.notice"
    : "library.workflow.editor.unlisted.memberDraft";
}

export function LibraryListingNotice(
  { canSave, conversationId, listing }: {
    readonly canSave: boolean;
    readonly listing: LibraryListing;
    readonly conversationId: string | null;
  },
) {
  const { translate } = useI18n();
  if (listing.kind === "listed" || listing.kind === "unknown") return null;
  return (
    <Alert role="status">
      <InfoIcon aria-hidden="true" />
      <AlertDescription className="flex flex-col gap-2">
        <p className="text-sm text-foreground">
          {translate(
            listing.kind === "unsaved"
              ? unsavedNotice(listing.published, canSave)
              : listing.kind === "saved"
              ? "library.workflow.editor.unlisted.saved"
              : "library.workflow.editor.unlisted.earlier",
          )}
        </p>
        {listing.kind === "unsaved"
          ? conversationId === null ? null : (
            <RouterLink
              to="/shared/conversations/$conversationId"
              params={{ conversationId }}
            >
              {translate("library.workflow.editor.unlisted.openConversation")}
            </RouterLink>
          )
          : (
            <RouterLink
              to="/library/workflows/$workflowId"
              params={{ workflowId: listing.copy.id }}
            >
              {translate("library.workflow.editor.unlisted.openSaved")}
            </RouterLink>
          )}
      </AlertDescription>
    </Alert>
  );
}
