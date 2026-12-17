import { useEffect } from "react";
import type {
  ErrorComponentProps,
  ParsedLocation,
} from "@tanstack/react-router";
import { redirect, useNavigate, useRouterState } from "@tanstack/react-router";
import { isUuid } from "@bakery/contracts/contracts";
import { authProblemCode, RouteAuthProblem } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailedState } from "../components/load-failed.tsx";
import { RouteError } from "../shell/AppLayout.tsx";
import { ForbiddenStatus, useWorkPath } from "../shell/status-pages.tsx";
import { AuthButton } from "../components/auth/auth-controls.tsx";
import { AuthError, AuthFrame } from "../components/auth/auth-frame.tsx";
import type { SessionController } from "./session.ts";
import {
  rememberCurrentReturnTo,
  rememberDestination,
  signedInExit,
} from "./auth-return.ts";
import {
  isAuthEntryPath,
  ORGANIZATIONS_PATH,
  SIGN_IN_PATH,
  TWO_FACTOR_PATH,
} from "./auth-paths.ts";
import { handleForbidden } from "./organization-selection.ts";
import { useQueryScopeController } from "./query-scope-context.tsx";

export { AUTH_RETURN_TO_KEY, rememberCurrentReturnTo } from "./auth-return.ts";
export {
  BACKUP_CODES_PATH,
  FORGOT_PASSWORD_PATH,
  INVITATION_PATH,
  isAuthEntryPath,
  isPublicAuthPath,
  isSettingsPath,
  ORGANIZATION_SETTINGS_PATH,
  ORGANIZATIONS_PATH,
  RECOVERY_CODE_PATH,
  REGISTER_PATH,
  SECURITY_SETTINGS_PATH,
  SESSION_REVOKE_PATH,
  SESSIONS_SETTINGS_PATH,
  SETUP_PATH,
  SIGN_IN_PATH,
  SIGN_OUT_PATH,
  TWO_FACTOR_DISABLE_PATH,
  TWO_FACTOR_PATH,
  TWO_FACTOR_SETTINGS_PATH,
  TWO_FACTOR_SETUP_PATH,
} from "./auth-paths.ts";

export function requireSession(
  session: SessionController,
  location: ParsedLocation,
): void {
  const { status } = session.getSnapshot();
  switch (status) {
    case "anonymous":
      rememberDestination(location);
      throw redirect({ to: SIGN_IN_PATH });
    case "expired":
      rememberDestination(location);
      throw redirect({ to: SIGN_IN_PATH, search: { reason: "expired" } });
    case "factor-pending":
      rememberDestination(location);
      throw redirect({ to: TWO_FACTOR_PATH });
    case "forbidden":
      throw new RouteAuthProblem("AUTH_FORBIDDEN");
    case "authenticated":
    case "unknown":
      // `unknown` only means this tab's first `identity()` call has not yet
      // resolved to a definite status for a non-auth reason (a transport
      // blip, an invalid response): every protected query still enforces
      // auth on the server, and `ProtectedRouteError` fails closed on the
      // 401 it gets back, so letting `unknown` through here cannot render
      // protected data to an unauthenticated visitor.
      return;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export function leaveWhenSignedIn(
  session: SessionController,
  invitation?: string,
): void {
  if (session.getSnapshot().status !== "authenticated") return;
  if (invitation !== undefined && isUuid(invitation)) {
    throw redirect({
      to: "/invitations/$invitationId",
      params: { invitationId: invitation },
      replace: true,
    });
  }
  const { href, reloadDocument } = signedInExit();
  throw redirect({ href, reloadDocument, replace: true });
}

/** Renders sign-in-required copy for a 401 Problem and keeps the deep link. */
export function AuthRequiredNotice() {
  const { translate } = useI18n();
  return (
    <LoadFailedState
      data-testid="auth-required"
      description={translate("problems.AUTH_REQUIRED.description")}
      title={translate("problems.AUTH_REQUIRED.title")}
      variant="page"
    />
  );
}

/** Renders second-factor-required copy while the effect navigates away. */
export function FactorRequiredNotice() {
  const { translate } = useI18n();
  return (
    <LoadFailedState
      data-testid="auth-factor-required"
      description={translate("problems.AUTH_FACTOR_REQUIRED.description")}
      title={translate("problems.AUTH_FACTOR_REQUIRED.title")}
      variant="page"
    />
  );
}

/**
 * Route-level boundary: maps an `AUTH_*` Problem thrown during load or render
 * to the same screen `requireSession` would have produced up front — a
 * forbidden session renders in place (navigating to `/organizations` unless
 * it is already the current route, since only a page there can still show
 * the picker), every other recognised session Problem navigates away. This
 * runs at render time, where `globalThis.location` is the destination the
 * principal actually asked for, so it uses `rememberCurrentReturnTo()`
 * directly rather than threading a `beforeLoad` location through. Any other
 * error keeps the generic `RouteError` boundary.
 */
export function ProtectedRouteError({ error, reset }: ErrorComponentProps) {
  const navigate = useNavigate();
  const queryScope = useQueryScopeController();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const code = authProblemCode(error);

  useEffect(() => {
    if (code === "AUTH_REQUIRED") {
      rememberCurrentReturnTo();
      void navigate({ to: SIGN_IN_PATH });
    } else if (code === "AUTH_INVALID" || code === "AUTH_EXPIRED") {
      rememberCurrentReturnTo();
      void navigate({ to: SIGN_IN_PATH, search: { reason: "expired" } });
    } else if (code === "AUTH_FACTOR_REQUIRED") {
      rememberCurrentReturnTo();
      void navigate({ to: TWO_FACTOR_PATH });
    } else if (code === "AUTH_FORBIDDEN" && pathname !== ORGANIZATIONS_PATH) {
      handleForbidden(queryScope);
      void navigate({
        to: ORGANIZATIONS_PATH,
        search: { reason: "forbidden" },
      });
    }
  }, [code, navigate, pathname, queryScope]);

  const refusal: SessionRefusal | null = code === "AUTH_FORBIDDEN"
    ? "forbidden"
    : code === "AUTH_REQUIRED" || code === "AUTH_INVALID" ||
        code === "AUTH_EXPIRED"
    ? "signedOut"
    : code === "AUTH_FACTOR_REQUIRED"
    ? "factorRequired"
    : null;
  if (refusal === null) return <RouteError error={error} reset={reset} />;
  if (isAuthEntryPath(pathname)) return <EntryRefusal refusal={refusal} />;
  return refusal === "forbidden"
    ? <ForbiddenStatus />
    : refusal === "signedOut"
    ? <AuthRequiredNotice />
    : <FactorRequiredNotice />;
}

export type SessionRefusal = "forbidden" | "signedOut" | "factorRequired";

const ENTRY_REFUSAL = {
  forbidden: {
    testId: "forbidden-state",
    title: "shell.states.statusForbiddenTitle",
    description: "shell.states.statusForbiddenDescription",
  },
  signedOut: {
    testId: "auth-required",
    title: "problems.AUTH_REQUIRED.title",
    description: "problems.AUTH_REQUIRED.description",
  },
  factorRequired: {
    testId: "auth-factor-required",
    title: "problems.AUTH_FACTOR_REQUIRED.title",
    description: "problems.AUTH_FACTOR_REQUIRED.description",
  },
} as const;

export function EntryRefusal(
  { refusal }: { readonly refusal: SessionRefusal },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const workPath = useWorkPath();
  const copy = ENTRY_REFUSAL[refusal];
  return (
    <AuthFrame>
      <AuthError
        action={refusal === "forbidden"
          ? (
            <AuthButton
              onClick={() => void navigate({ to: workPath })}
              type="button"
            >
              {translate("shell.states.statusGoToWork")}
            </AuthButton>
          )
          : undefined}
        data-testid={copy.testId}
        description={translate(copy.description)}
        headingLevel={1}
        title={translate(copy.title)}
      />
    </AuthFrame>
  );
}
