import { SIGN_OUT_PATH } from "../app/auth-paths.ts";
import { AuthButton, AuthLink } from "../components/auth/auth-controls.tsx";
import {
  AuthChoice,
  AuthChoiceList,
  AuthError,
  AuthFrame,
  AuthHeading,
  AuthLoadingRows,
  AuthLoadMore,
  AuthNotice,
  AuthStack,
  AuthText,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

export type OrganizationChoice = {
  readonly id: string;
  readonly name: string;
  /** Already-translated role hint, or `null` for a membership with no role. */
  readonly role: string | null;
  /** The single character shown in the row's tile. */
  readonly initial: string;
};

export type OrganizationsScreenProps = {
  readonly state: "loading" | "ready" | "empty" | "removed" | "error";
  /** `ready` only. */
  readonly organizations: readonly OrganizationChoice[];
  /**
   * `ready` only: the previously selected organization stopped granting
   * access, so the chooser reopened with an explanation.
   */
  readonly forbidden: boolean;
  /**
   * `ready` only, and only when another page exists — the artboard's two
   * illustrative memberships have none, a real installation can.
   */
  readonly loadMore:
    | { readonly state: "ready" | "loading" | "error" }
    | null;
  /**
   * `paused`: organization creation is switched off for this installation,
   * so "Create organization" shows disabled with the reason. `hidden` shows
   * nothing (open or not yet known).
   */
  readonly creation?: "hidden" | "paused";
  readonly onSelect: (organizationId: string) => void;
  /** Retries the membership query (`empty`/`removed`/`error`). */
  readonly onRefresh: () => void;
  readonly onLoadMore: () => void;
};

export function OrganizationsScreen(
  {
    creation = "hidden",
    forbidden,
    loadMore,
    onLoadMore,
    onRefresh,
    onSelect,
    organizations,
    state,
  }: OrganizationsScreenProps,
) {
  const { translate } = useI18n();

  if (state === "empty" || state === "removed") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid={`organizations-${state}`}
          description={translate("auth.organizations.emptyDescription")}
          title={translate(
            state === "removed"
              ? "auth.organizations.removedTitle"
              : "auth.organizations.empty",
          )}
        />
        <AuthNotice tone="warning">
          {translate("auth.organizations.noAccessNotice")}
        </AuthNotice>
        <AuthButton onClick={onRefresh} type="button" variant="outline">
          {translate("auth.organizations.refresh")}
        </AuthButton>
        <AuthLink href={SIGN_OUT_PATH} standalone>
          {translate("auth.organizations.signOut")}
        </AuthLink>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <AuthHeading
        data-paged-heading="organizations"
        data-testid="organizations-page"
        description={translate("auth.organizations.description")}
        title={translate("auth.organizations.title")}
      />
      {forbidden
        ? (
          <AuthNotice tone="warning">
            {translate("auth.organizations.forbiddenNotice")}
          </AuthNotice>
        )
        : null}
      {state === "loading"
        ? (
          <LoadingArea>
            <AuthLoadingRows data-testid="organizations-loading" />
          </LoadingArea>
        )
        : state === "error"
        ? (
          <AuthError
            action={
              <AuthButton onClick={onRefresh} type="button">
                {translate("core.actions.retry")}
              </AuthButton>
            }
            data-testid="organizations-error"
            description={translate("problems.UNKNOWN.description")}
            title={translate("shell.states.errorTitle")}
          />
        )
        : (
          <AuthChoiceList
            data-paged-list="organizations"
            data-testid="organizations-list"
          >
            {organizations.map((organization) => (
              <AuthChoice
                description={organization.role}
                initial={organization.initial}
                key={organization.id}
                onSelect={() => onSelect(organization.id)}
                title={organization.name}
              />
            ))}
          </AuthChoiceList>
        )}
      {loadMore
        ? (
          <AuthLoadMore
            labels={{
              controls: translate("core.pagination.controls"),
              loadMore: translate("core.pagination.loadMore"),
              loading: translate("core.pagination.loading"),
              retry: translate("core.pagination.retry"),
            }}
            name="organizations"
            onLoadMore={onLoadMore}
            state={loadMore.state}
          />
        )
        : null}
      {creation === "paused"
        ? (
          <AuthStack data-testid="organization-creation-paused">
            <AuthButton
              aria-describedby="organization-creation-reason"
              disabled
              type="button"
              variant="outline"
            >
              {translate("features.createOrganization.label")}
            </AuthButton>
            <AuthText id="organization-creation-reason">
              {translate("features.createOrganization.paused")}
            </AuthText>
          </AuthStack>
        )
        : null}
      <AuthLink href={SIGN_OUT_PATH} standalone>
        {translate("auth.organizations.useDifferentAccount")}
      </AuthLink>
    </AuthFrame>
  );
}
