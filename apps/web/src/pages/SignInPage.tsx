import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type { MessageKey } from "@bakery/i18n";
import { PASSWORD_POLICY } from "@bakery/contracts/auth-provider-client";
import { type AuthProblemCode, authProblemCode } from "../api/client.ts";
import {
  AuthProviderError,
  type AuthProviderFailureCode,
} from "@bakery/contracts/auth-provider-client";
import { useBakeryApi } from "../api/context.tsx";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { formatWait } from "../app/retry-wait.ts";
import {
  installationPublicAddressQueryOptions,
  invitationPreviewQueryOptions,
} from "../api/query.ts";
import {
  focusFirstInvalidField,
  looksLikeEmail,
  useSingleFlightSubmit,
} from "../app/auth-form.ts";
import {
  isDesktopSignInReturn,
  peekReturnTo,
  postSignInDestination,
  rememberReturnTo,
  safeSessionStorage,
} from "../app/auth-return.ts";
import {
  FORGOT_PASSWORD_PATH,
  INVITATION_PATH,
  ORGANIZATIONS_PATH,
  REGISTER_PATH,
  SIGN_IN_PATH,
  TWO_FACTOR_PATH,
} from "../app/auth-required.tsx";
import * as organizationSelection from "../app/organization-selection.ts";
import { useQueryScopeController } from "../app/query-scope-context.tsx";
import type { SessionContinuationResult } from "../app/session.ts";
import { useSessionController } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useAuthEntryProps } from "../screens/auth-brand.tsx";
import { useInvitationSignInProps } from "../screens/invitation-sign-in.tsx";
import { signInWithPasskey } from "../app/passkey-sign-in.ts";
import { browserCredentials } from "../app/webauthn.ts";
import { InvitationScreen } from "../screens/InvitationScreen.tsx";
import {
  SIGN_IN_EMAIL_FIELD_ID,
  SIGN_IN_PASSWORD_FIELD_ID,
  SignInScreen,
} from "../screens/SignInScreen.tsx";
import { OfflineRead, useOffline } from "../shell/offline-read.tsx";

/**
 * The message under the form for each failed attempt, one at a time. A rate
 * limit that told us when to try again names the wait; one that did not says
 * to wait a moment. Being offline or not reaching the server is a warning,
 * not a mistake the person made.
 */
function failureMessage(
  code: AuthProviderFailureCode | null,
  retryAfterSeconds: number | null,
): {
  readonly key: MessageKey;
  readonly tone: "error" | "warning";
  readonly waitSeconds: number | null;
} | null {
  switch (code) {
    case null:
      return null;
    case "INVALID_CREDENTIALS":
      return {
        key: "auth.signIn.genericFailure",
        tone: "error",
        waitSeconds: null,
      };
    case "RATE_LIMITED":
      return retryAfterSeconds === null
        ? {
          key: "auth.signIn.rateLimitedNoWait",
          tone: "error",
          waitSeconds: null,
        }
        : {
          key: "auth.signIn.rateLimited",
          tone: "error",
          waitSeconds: retryAfterSeconds,
        };
    case "LOCKED":
      return { key: "auth.signIn.locked", tone: "error", waitSeconds: null };
    case "PASSWORD_TOO_LONG":
      return null;
    case "CROSS_ORIGIN_BLOCKED":
      return {
        key: "auth.signIn.crossOrigin",
        tone: "error",
        waitSeconds: null,
      };
    case "NETWORK":
      return {
        key: "auth.signIn.unreachable",
        tone: "warning",
        waitSeconds: null,
      };
    default:
      return {
        key: "auth.signIn.tryAgainLater",
        tone: "warning",
        waitSeconds: null,
      };
  }
}

type AuthContinuationStatus =
  | "anonymous"
  | "expired"
  | "factor-pending"
  | "forbidden";

function authContinuationStatusForCode(
  code: AuthProblemCode | null,
): AuthContinuationStatus | null {
  switch (code) {
    case "AUTH_REQUIRED":
      return "anonymous";
    case "AUTH_INVALID":
    case "AUTH_EXPIRED":
      return "expired";
    case "AUTH_FACTOR_REQUIRED":
      return "factor-pending";
    case "AUTH_FORBIDDEN":
      return "forbidden";
    default:
      return null;
  }
}

/**
 * `/sign-in`: three request shapes share this one route through
 * `SignInPage`'s props rather than three separate pages, matching
 * `routeCoverage`'s single `sign-in` entry — `invitation` switches the
 * `context` variant used to sign in toward a pending invitation
 * (`auth.js` `invite-login`), `reason==="expired"` renders the dead-end
 * session-expired interstitial in place of the form (`auth.js` `expired`),
 * and the bare route is the ordinary sign-in form (`auth.js` `login`,
 * whose only reachable Paper artboard is `github-disabled` — GitHub OAuth
 * is out of scope for #127, so the button never renders here).
 *
 * `signInEmail` → `signed-in` continues through a fresh
 * `session.refreshForContinuation()` → `organizationSelection.resolve()` →
 * `postSignInDestination()` for the ordinary form; the invitation form
 * instead returns straight to `/invitations/:id` (with or without an
 * intervening two-factor challenge — the pending destination is remembered
 * before navigating there so `postSignInDestination` still resolves it
 * afterwards).
 * `two-factor-required` hands off to `/sign-in/two-factor` without consuming
 * the remembered deep link either way.
 * After credentials are accepted, a session or organization-resolution
 * failure retries only that continuation; it never resubmits the credentials.
 * An unknown sign-in response first reconciles the session. If that identity
 * response is indeterminate, the page exposes continuation retry instead of
 * replaying credentials.
 *
 * Definitive provider failures keep their existing states. An outcome-unknown
 * provider failure reconciles the session before showing a continuation-only
 * recovery state.
 */
export function SignInPage(
  { invitation, reason }: {
    readonly invitation: string | null;
    readonly reason: "expired" | "factor" | null;
  },
) {
  const { locale, translate } = useI18n();
  const entry = useAuthEntryProps();
  const api = useBakeryApi();
  const session = useSessionController();
  const queryScope = useQueryScopeController();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailProblem, setEmailProblem] = useState<
    "empty" | "malformed" | null
  >(null);
  const [passwordInvalid, setPasswordInvalid] = useState(false);
  const [failureCode, setFailureCode] = useState<
    AuthProviderFailureCode | null
  >(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(
    null,
  );
  const [dismissedExpired, setDismissedExpired] = useState(false);
  const [passkeyFailure, setPasskeyFailure] = useState<
    "unsupported" | "failed" | null
  >(null);
  const [movingOn, setMovingOn] = useState<"two-factor" | null>(null);
  const offline = useOffline();
  const [postAuthenticationFailure, setPostAuthenticationFailure] = useState(
    false,
  );
  const continuationAbort = useRef<AbortController | null>(null);
  const mutationAbort = useRef<AbortController | null>(null);
  const resetContinuationState = () => {
    setEmailProblem(null);
    setPasswordInvalid(false);
    setFailureCode(null);
    setRetryAfterSeconds(null);
    setPassword("");
    setDismissedExpired(false);
    setPostAuthenticationFailure(false);
  };
  const abortContinuation = () => {
    continuationAbort.current?.abort();
    continuationAbort.current = null;
  };
  const abortMutation = () => {
    mutationAbort.current?.abort();
    mutationAbort.current = null;
  };
  useEffect(() => () => {
    abortContinuation();
    abortMutation();
  }, []);

  const registerHref = invitation === null
    ? REGISTER_PATH
    : `${REGISTER_PATH}?invitation=${invitation}`;
  const onRegister = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented || event.button !== 0 || event.metaKey ||
      event.ctrlKey || event.shiftKey || event.altKey ||
      (event.currentTarget.target && event.currentTarget.target !== "_self") ||
      event.currentTarget.hasAttribute("download")
    ) return;
    event.preventDefault();
    abortMutation();
    abortContinuation();
    void navigate({
      to: REGISTER_PATH,
      search: invitation === null ? {} : { invitation },
    });
  };

  const onForgotPassword = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented || event.button !== 0 || event.metaKey ||
      event.ctrlKey || event.shiftKey || event.altKey
    ) return;
    event.preventDefault();
    abortMutation();
    abortContinuation();
    void navigate({ to: FORGOT_PASSWORD_PATH });
  };

  const rememberInvitationDestination = () => {
    if (!invitation) return;
    rememberReturnTo(
      { pathname: `/invitations/${invitation}`, search: "", hash: "" },
      safeSessionStorage(),
    );
  };

  const navigateForAuthStatus = async (
    status: AuthContinuationStatus,
    signal: AbortSignal,
    keepFailure = false,
  ): Promise<void> => {
    if (signal.aborted) return;
    if (status === "anonymous" && keepFailure) {
      setPassword("");
      return;
    }
    // Reconciliation can discover any auth status after the provider response
    // was indeterminate. Preserve the invitation before handing off to the
    // status-specific route, without retaining the submitted credentials.
    rememberInvitationDestination();
    if (status === "forbidden") {
      organizationSelection.handleForbidden(queryScope);
      if (signal.aborted) return;
      await navigate({
        to: ORGANIZATIONS_PATH,
        search: { reason: "forbidden" },
      });
      return;
    }
    if (status === "factor-pending") {
      await navigate({ to: TWO_FACTOR_PATH });
      return;
    }
    // Same-route auth transitions do not remount this page. Drop the
    // consumed continuation state before exposing the fresh sign-in route.
    resetContinuationState();
    await navigate({
      to: SIGN_IN_PATH,
      ...(status === "expired" ? { search: { reason: "expired" } } : {}),
    });
  };

  // `?invitation=` switches this route to Paper's `invite-login` artboard:
  // the anonymous preview fills the summary column and locks the address
  // field to the invited one, so the visitor can only sign in as the
  // account the invitation was addressed to. A preview that does not
  // resolve means the invitation is no longer pending and unexpired, so
  // there is nothing to sign in toward — the same `invite/revoked` dead end
  // `/invitations/:id` shows.
  const preview = useQuery({
    ...invitationPreviewQueryOptions(api, invitation ?? ""),
    enabled: invitation !== null,
  });
  const publicAddress = useQuery({
    ...installationPublicAddressQueryOptions(api),
    enabled: failureCode === "CROSS_ORIGIN_BLOCKED",
  });
  const invited = invitation === null ? null : preview.data ?? null;
  const invitedEmail = invited?.email ?? null;
  const invitationSignIn = useInvitationSignInProps({
    invitation: invited,
    registerHref: `${REGISTER_PATH}?invitation=${invitation ?? ""}`,
  });

  const continueWithSession = async (
    result: SessionContinuationResult,
    signal: AbortSignal,
    keepFailure = false,
  ): Promise<void> => {
    if (signal.aborted) return;
    if (result.freshness !== "fresh") {
      setPostAuthenticationFailure(true);
      return;
    }
    const snapshot = result.snapshot;
    if (snapshot.status === "unknown") {
      setPostAuthenticationFailure(true);
      return;
    }
    if (snapshot.status !== "authenticated") {
      await navigateForAuthStatus(snapshot.status, signal, keepFailure);
      return;
    }
    if (invitation) {
      if (signal.aborted) return;
      await navigate({
        to: INVITATION_PATH,
        params: { invitationId: invitation },
      });
      return;
    }
    const outcome = await organizationSelection.resolve(
      api,
      queryScope,
      undefined,
      signal,
    );
    if (signal.aborted) return;
    // Keep accepted-credential recovery visible until the destination commits.
    // Its identity loader may still be pending after scope resolution succeeds.
    const destination = postSignInDestination({ outcome });
    // A desktop sign-in question is a server page: leave the app for it.
    if (isDesktopSignInReturn(destination)) {
      globalThis.location.assign(destination);
      return;
    }
    await navigate({ to: destination });
  };

  const continueAfterAuthentication = async () => {
    const controller = new AbortController();
    continuationAbort.current?.abort();
    continuationAbort.current = controller;
    const { signal } = controller;
    try {
      const result = await session.refreshForContinuation(signal);
      await continueWithSession(result, signal);
    } catch (error) {
      if (signal.aborted) return;
      const status = authContinuationStatusForCode(authProblemCode(error));
      if (status !== null) {
        await navigateForAuthStatus(status, signal);
        return;
      }
      // Credentials were accepted already. Retrying this operation must not
      // submit them again after a scope lookup fails.
      setPostAuthenticationFailure(true);
    } finally {
      if (continuationAbort.current === controller) {
        continuationAbort.current = null;
      }
    }
  };

  useEffect(() => {
    if (failureCode === null) return;
    // The message is announced under the form; focus goes back to the fields.
    document.getElementById(
      invitedEmail === null && failureCode !== "PASSWORD_TOO_LONG"
        ? SIGN_IN_EMAIL_FIELD_ID
        : SIGN_IN_PASSWORD_FIELD_ID,
    )?.focus();
  }, [failureCode, retryAfterSeconds, invitedEmail]);

  const [submitting, run] = useSingleFlightSubmit(async () => {
    if (postAuthenticationFailure) {
      await continueAfterAuthentication();
      return;
    }
    const trimmedEmail = (invitedEmail ?? email).trim();
    const emailEmpty = trimmedEmail.length === 0;
    const emailShapeBad = !emailEmpty && !looksLikeEmail(trimmedEmail);
    const emailBad = emailEmpty || emailShapeBad;
    const passwordBad = password.length === 0;
    setEmailProblem(emailEmpty ? "empty" : emailShapeBad ? "malformed" : null);
    setPasswordInvalid(passwordBad);
    setFailureCode(null);
    setRetryAfterSeconds(null);
    setPasskeyFailure(null);
    setPostAuthenticationFailure(false);
    if (emailBad || passwordBad) {
      focusFirstInvalidField([
        { id: SIGN_IN_EMAIL_FIELD_ID, invalid: emailBad },
        { id: SIGN_IN_PASSWORD_FIELD_ID, invalid: passwordBad },
      ]);
      return;
    }

    const controller = new AbortController();
    abortMutation();
    mutationAbort.current = controller;
    const { signal } = controller;
    try {
      try {
        const result = await api.auth.signInEmail(
          { email: trimmedEmail, password },
          signal,
        );
        if (signal.aborted) return;
        setPassword("");
        if (result.kind === "two-factor-required") {
          if (invitation) rememberInvitationDestination();
          setMovingOn("two-factor");
          await navigate({ to: TWO_FACTOR_PATH });
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof AuthProviderError ? error.code : null;
        if (code === "INVALID_EMAIL") {
          setEmailProblem("malformed");
          focusFirstInvalidField([{
            id: SIGN_IN_EMAIL_FIELD_ID,
            invalid: true,
          }]);
          return;
        }
        if (
          code === "INVALID_CREDENTIALS" ||
          code === "RATE_LIMITED" ||
          code === "LOCKED" ||
          code === "CROSS_ORIGIN_BLOCKED" ||
          code === "PASSWORD_TOO_LONG"
        ) {
          if (code === "INVALID_CREDENTIALS") setPassword("");
          if (code === "PASSWORD_TOO_LONG") setPasswordInvalid(true);
          setFailureCode(code ?? "UNAVAILABLE");
          setRetryAfterSeconds(
            error instanceof AuthProviderError ? error.retryAfterSeconds : null,
          );
          return;
        }
        setFailureCode(code === "NETWORK" ? "NETWORK" : "UNAVAILABLE");

        setPassword("");
        try {
          const reconciled = await session.refreshForContinuation(signal);
          if (signal.aborted) return;
          await continueWithSession(reconciled, signal, true);
        } catch (reconciliationError) {
          if (signal.aborted) return;
          const status = authContinuationStatusForCode(
            authProblemCode(reconciliationError),
          );
          if (status !== null) {
            await navigateForAuthStatus(status, signal, true);
            return;
          }
          setPostAuthenticationFailure(true);
        }
        return;
      }
      await continueAfterAuthentication();
    } finally {
      if (mutationAbort.current === controller) {
        mutationAbort.current = null;
      }
    }
  });

  const [passkeyPending, runPasskey] = useSingleFlightSubmit(async () => {
    setPasskeyFailure(null);
    setFailureCode(null);
    setRetryAfterSeconds(null);
    const controller = new AbortController();
    abortMutation();
    mutationAbort.current = controller;
    const { signal } = controller;
    try {
      const outcome = await signInWithPasskey({ auth: api.auth }, signal);
      if (signal.aborted) return;
      if (outcome.kind === "failed") {
        if (outcome.reason !== "canceled") setPasskeyFailure(outcome.reason);
        return;
      }
      setPassword("");
      if (outcome.kind === "two-factor-required") {
        if (invitation) rememberInvitationDestination();
        setMovingOn("two-factor");
        await navigate({ to: TWO_FACTOR_PATH });
        return;
      }
      await continueAfterAuthentication();
    } finally {
      if (mutationAbort.current === controller) {
        mutationAbort.current = null;
      }
    }
  });

  // The invitation variant waits for its preview instead of rendering the
  // brand shell first and swapping columns once the summary arrives.
  if (movingOn === "two-factor" || (invitation !== null && preview.isPending)) {
    return (
      <UI.AuthEntry
        {...entry}
      >
        <UI.Stack data-testid="sign-in-two-factor" gap="spacious">
          {offline && movingOn === null ? <OfflineRead /> : (
            <>
              <UI.Heading level="page" tabIndex={-1}>
                {translate("shell.states.loadingTitle")}
              </UI.Heading>
              <UI.Skeleton shape="text" />
            </>
          )}
        </UI.Stack>
      </UI.AuthEntry>
    );
  }

  const refusedAddressLink = failureCode === "CROSS_ORIGIN_BLOCKED" &&
      publicAddress.data !== undefined
    ? {
      text: publicAddress.data.address,
      href: new URL(
        window.location.pathname + window.location.search,
        publicAddress.data.address,
      ).href,
    }
    : undefined;
  const failureText = refusedAddressLink !== undefined
    ? {
      key: "auth.signIn.crossOriginAddress" as const,
      tone: "error" as const,
      waitSeconds: null,
    }
    : failureCode === "CROSS_ORIGIN_BLOCKED" && publicAddress.isPending
    ? null
    : failureMessage(failureCode, retryAfterSeconds) ??
      (offline
        ? {
          key: "auth.signIn.offlineNotice" as const,
          tone: "warning" as const,
          waitSeconds: null,
        }
        : null);
  const passkeyFailureKey = passkeyFailure === null
    ? null
    : passkeyFailure === "unsupported"
    ? "auth.signIn.passkeyUnsupported" as const
    : "auth.signIn.passkeyFailed" as const;
  const state = postAuthenticationFailure
    ? "continuation-failed"
    : reason === "expired" && !dismissedExpired
    ? "expired"
    : "form";

  const previewFailure = preview.isError ? preview.error : null;
  if (
    previewFailure !== null && previewFailure.kind === "problem" &&
    (previewFailure.problem.code === "RESOURCE_NOT_FOUND" ||
      previewFailure.problem.code === "MALFORMED_REQUEST")
  ) {
    return (
      <InvitationScreen
        onAccept={() => {}}
        onBackToSignIn={() =>
          void navigate(leaveDeadEnd({ to: SIGN_IN_PATH, search: {} }))}
        onCreateAccount={() => {}}
        onDecline={() => {}}
        onOpenOrganization={() => {}}
        onSignIn={() => {}}
        onSwitchAccount={() => {}}
        signInHref={SIGN_IN_PATH}
        state="revoked"
      />
    );
  }

  return (
    <SignInScreen
      {...(invited === null ? {} : {
        ...invitationSignIn,
        footer: (
          <UI.Link href={registerHref} onClick={onRegister}>
            {translate("auth.invitationSignIn.needAccount")}
          </UI.Link>
        ),
      })}
      email={invitedEmail ?? email}
      emailError={emailProblem === "empty"
        ? "auth.signIn.emailRequired"
        : "auth.signIn.emailMalformed"}
      emailInvalid={emailProblem !== null}
      failure={failureText?.key ?? null}
      failureParams={failureText?.waitSeconds == null
        ? undefined
        : { wait: formatWait(failureText.waitSeconds, locale) }}
      failureTone={failureText?.tone ?? "error"}
      {...(refusedAddressLink === undefined
        ? {}
        : { failureLink: refusedAddressLink })}
      focusRecoveryHeading
      onForgotPassword={onForgotPassword}
      returnKept={peekReturnTo() !== null}
      notice={reason === "factor" ? "auth.factorRequired.description" : null}
      onBackToSignIn={() => {
        abortContinuation();
        abortMutation();
        setFailureCode(null);
        setPostAuthenticationFailure(false);
        setPassword("");
      }}
      onEmailChange={(value) => {
        setEmail(value);
        setEmailProblem(null);
      }}
      offline={offline}
      onPasskeySignIn={invited === null && browserCredentials() !== null
        ? () => void runPasskey()
        : undefined}
      passkeyFailure={passkeyFailureKey}
      passkeyPending={passkeyPending}
      onPasswordChange={(value) => {
        setPassword(value);
        setPasswordInvalid(false);
        if (failureCode === "PASSWORD_TOO_LONG") setFailureCode(null);
      }}
      onRegister={onRegister}
      onRetry={() => void run()}
      onSignInAgain={() => {
        abortContinuation();
        abortMutation();
        setDismissedExpired(true);
      }}
      onSubmit={() => void run()}
      onUseDifferentAccount={() => {
        abortContinuation();
        abortMutation();
        setDismissedExpired(true);
      }}
      password={password}
      passwordError={failureCode === "PASSWORD_TOO_LONG"
        ? "auth.signIn.passwordTooLong"
        : "auth.signIn.passwordRequired"}
      passwordErrorParams={{ limit: String(PASSWORD_POLICY.maxLength) }}
      passwordInvalid={passwordInvalid}
      pending={submitting}
      registerHref={registerHref}
      state={state}
      variant={invited === null ? "brand" : "context"}
    />
  );
}
