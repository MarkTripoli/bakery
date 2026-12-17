import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Notice } from "@/components/page-layout";
import { InlineLink } from "@/components/ui/inline-link";
import { useBakeryApi } from "../api/context.tsx";
import {
  installationHeldQueryOptions,
  installationRestoreQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

/**
 * The bar while an update has paused work and the server still answers
 * (#59 slice 5): nothing to do, nothing to dismiss; it goes when the pause does.
 */
function UpdatePausedBar() {
  const { translate } = useI18n();
  return (
    <Notice
      className="mb-6"
      data-ui-region="update-paused"
      role="status"
      tone="information"
    >
      <div className="flex flex-col gap-1">
        <p className="m-0 font-medium text-foreground">
          {translate("shell.states.updatePausedTitle")}
        </p>
        <p className="m-0 text-muted-foreground">
          {translate("shell.states.updatePausedDescription")}
        </p>
      </div>
    </Notice>
  );
}

/** The page where an installation administrator finishes the restore. */
const RESTORE_PATH = "/installation/restore";

/**
 * The banner on every page while an unfinished restore holds Bakery (#64 E4,
 * design-ux): everyone can read, nobody can start or change work. An
 * installation administrator gets the way to finish it; anyone else is told
 * who can. It cannot be dismissed, and it is not drawn on the page where the
 * restore is finished, which says the same in full.
 */
export function HeldBanner(
  { pathname, updatePaused = false }: {
    readonly pathname: string;
    /** The server answers and says an update has paused work (#59). */
    readonly updatePaused?: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const held = useQuery(installationHeldQueryOptions(api)).data === true;
  // Only an installation administrator can read the restore, so a record here
  // is how the banner knows to offer the way to finish it.
  const administrator = useQuery(
    installationRestoreQueryOptions(api, scope, held),
  ).data != null;
  // A held installation wins the slot: finishing the restore comes first.
  if (!held) return updatePaused ? <UpdatePausedBar /> : null;
  if (pathname === RESTORE_PATH) return null;
  return (
    <Notice
      action={administrator
        ? (
          <InlineLink
            href={RESTORE_PATH}
            onClick={(event) => {
              event.preventDefault();
              void navigate({ to: RESTORE_PATH });
            }}
          >
            {translate("shell.states.heldAction")}
          </InlineLink>
        )
        : undefined}
      className="mb-6"
      data-ui-region="restore-held"
      role="status"
      tone="warning"
    >
      <div className="flex flex-col gap-1">
        <p className="m-0 text-foreground">
          {translate("shell.states.heldTitle")}
        </p>
        <p className="m-0 text-muted-foreground">
          {translate(
            administrator
              ? "shell.states.heldAdministrator"
              : "shell.states.heldMember",
          )}
        </p>
      </div>
    </Notice>
  );
}
