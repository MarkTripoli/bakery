import * as UI from "@bakery/ui";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { LibraryListing } from "./use-library-listing.ts";

export function LibraryListingNotice(
  { conversationId, listing }: {
    readonly listing: LibraryListing;
    readonly conversationId: string | null;
  },
) {
  const { translate } = useI18n();
  if (listing.kind === "listed" || listing.kind === "unknown") return null;
  return (
    <UI.InlineNotice tone="information">
      <UI.Stack gap="compact">
        <UI.Text>
          {translate(
            listing.kind === "saved"
              ? "library.workflow.editor.unlisted.saved"
              : listing.kind === "earlier"
              ? "library.workflow.editor.unlisted.earlier"
              : "library.workflow.editor.unlisted.notice",
          )}
        </UI.Text>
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
      </UI.Stack>
    </UI.InlineNotice>
  );
}
