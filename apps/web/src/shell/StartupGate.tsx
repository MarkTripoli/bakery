import { type ReactNode, useEffect, useRef, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { LoadFailedState } from "@/components/load-failed";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { InlineLink } from "@/components/ui/inline-link";
import { authProblemCode } from "../api/client.ts";
import { asyncKindForError } from "../app/async-state.ts";
import {
  RECOVERY_CODE_PATH,
  SIGN_IN_PATH,
  TWO_FACTOR_PATH,
} from "../app/auth-required.tsx";
import { focusAfterPaint } from "../app/focus.ts";
import { rememberDestination } from "../app/auth-return.ts";
import * as organizationSelection from "../app/organization-selection.ts";
import {
  useProtectedScope,
  useQueryScopeController,
} from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { RouteSkeleton } from "./RouteSkeleton.tsx";

/** A fast start shows no skeleton: it appears only when the wait passes this. */
export const STARTUP_SKELETON_DELAY_MS = 200;
/** After this the skeleton says it is taking longer than usual. */
export const STARTUP_SLOW_AFTER_MS = 8_000;

/** An information card for a refusal; focus lands on its title so it is read. */
function RefusalCard(
  { action, description, title }: {
    readonly action: ReactNode;
    readonly description: string;
    readonly title: string;
  },
) {
  useEffect(() => {
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>(
        '[data-testid="startup-error"] :is(h1, h2, h3)',
      )
    );
  }, []);
  return (
    <Empty
      data-testid="startup-error"
      className="bg-card font-sans text-card-foreground"
    >
      <EmptyHeader>
        <h1 className="m-0 text-lg font-medium tracking-tight text-foreground">
          {title}
        </h1>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>{action}</EmptyContent>
    </Empty>
  );
}

function AccountOffCard({ onSignOut }: { readonly onSignOut: () => void }) {
  const { translate } = useI18n();
  const queryScope = useQueryScopeController();
  useEffect(() => {
    organizationSelection.handleForbidden(queryScope);
  }, [queryScope]);
  return (
    <RefusalCard
      action={
        <Button
          className="pointer-coarse:h-11"
          onClick={onSignOut}
          type="button"
        >
          {translate("core.actions.signOut")}
        </Button>
      }
      description={translate("shell.startup.accountOff.body")}
      title={translate("shell.startup.accountOff.title")}
    />
  );
}

/**
 * After a retry opens the gate, the card that held focus is gone. Puts focus on
 * the page's heading and keeps it there while the page swaps its loading
 * heading for its own (a frame at a time, for about a second), unless the
 * person has already moved focus somewhere else.
 */
function holdFocusOnHeading(frames = 60): void {
  let last: HTMLElement | null = null;
  const settle = () => {
    const active = document.activeElement;
    const lost = !active || active === document.body;
    if (!lost && active !== last) return;
    const heading = document.querySelector<HTMLElement>("main h1");
    if (heading !== null && heading !== last) {
      if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
      heading.focus();
      last = heading;
    }
    if (frames-- > 0) requestAnimationFrame(settle);
  };
  requestAnimationFrame(() => requestAnimationFrame(settle));
}

/**
 * A page's content does not render until the app knows which organization the
 * person is in. A page drawn for a provisional scope may be wrong, and showing
 * it and then replacing it is the flash (and how edits are lost), so the
 * content area waits: nothing for a fast start, the page skeleton after
 * 200 ms, a slow line after 8 s, and an error with its way on when the
 * organization cannot be loaded. Once content has rendered it is never taken
 * back: a later reload updates it in place.
 */
export function StartupGate(
  { children, enabled, failure, onRetry, onSignOut, signOutHref }: {
    readonly children: ReactNode;
    /** False for routes that need no organization (installation, fixtures). */
    readonly enabled: boolean;
    /** The organization lookup's failure, or `null`. */
    readonly failure: unknown;
    readonly onRetry: () => void;
    readonly onSignOut: () => void;
    readonly signOutHref: string;
  },
) {
  const scope = useProtectedScope();
  const queryScope = useQueryScopeController();
  const navigate = useNavigate();
  const location = useRouterState({ select: (state) => state.location });
  const { translate } = useI18n();
  const resolved = !enabled || scope.organizationId !== null;
  // Content, then skeleton, then content never happens.
  const shown = useRef(false);
  if (resolved) shown.current = true;
  const [phase, setPhase] = useState<"quiet" | "skeleton" | "slow">("quiet");
  useEffect(() => {
    if (shown.current) return;
    setPhase("quiet");
    const skeleton = globalThis.setTimeout(
      () => setPhase("skeleton"),
      STARTUP_SKELETON_DELAY_MS,
    );
    const slow = globalThis.setTimeout(
      () => setPhase("slow"),
      STARTUP_SLOW_AFTER_MS,
    );
    return () => {
      globalThis.clearTimeout(skeleton);
      globalThis.clearTimeout(slow);
    };
  }, [resolved]);

  // Where a failure card was shown. When a retry then gets through at that
  // same place, focus goes to the page's heading instead of being lost with
  // the card; at another place (the person moved on) it is left alone.
  const failedAt = useRef<string | null>(null);
  const showingFailure = !shown.current && failure !== null &&
    failure !== undefined;
  useEffect(() => {
    if (showingFailure) failedAt.current = location.href;
  }, [showingFailure, location.href]);
  useEffect(() => {
    if (!resolved || failedAt.current === null) return;
    const at = failedAt.current;
    failedAt.current = null;
    if (at === location.href) holdFocusOnHeading();
    // Only the moment the gate opens: later navigation is the page's own.
  }, [resolved]);

  if (shown.current) return <>{children}</>;

  if (failure !== null && failure !== undefined) {
    const offline = asyncKindForError(failure) === "offline" ||
      (typeof navigator !== "undefined" && navigator.onLine === false);
    const code = authProblemCode(failure);
    const forbidden = code === "AUTH_FORBIDDEN";
    const authRequired = code !== null && !forbidden;
    const recover = (
      to:
        | typeof SIGN_IN_PATH
        | typeof TWO_FACTOR_PATH
        | typeof RECOVERY_CODE_PATH,
    ) => {
      if (queryScope.getSnapshot() !== scope) return;
      rememberDestination(location);
      void navigate({
        to,
        ...(code === "AUTH_EXPIRED" || code === "AUTH_INVALID"
          ? { search: { reason: "expired" } }
          : {}),
      });
    };
    const signOut = offline ? null : (
      <InlineLink
        className="text-sm"
        href={signOutHref}
        onClick={(event) => {
          event.preventDefault();
          onSignOut();
        }}
      >
        {translate("core.actions.signOut")}
      </InlineLink>
    );
    if (forbidden) return <AccountOffCard onSignOut={onSignOut} />;
    if (authRequired) {
      const factor = code === "AUTH_FACTOR_REQUIRED";
      const kind = factor ? "verify" : "signedOut";
      return (
        <RefusalCard
          action={
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Button
                className="pointer-coarse:h-11"
                onClick={() => recover(factor ? TWO_FACTOR_PATH : SIGN_IN_PATH)}
                type="button"
              >
                {translate(`shell.startup.${kind}.action` as never)}
              </Button>
              {factor
                ? (
                  <InlineLink
                    className="text-sm"
                    href={RECOVERY_CODE_PATH}
                    onClick={(event) => {
                      event.preventDefault();
                      recover(RECOVERY_CODE_PATH);
                    }}
                  >
                    {translate("auth.twoFactor.useBackupCode")}
                  </InlineLink>
                )
                : null}
            </div>
          }
          description={translate(`shell.startup.${kind}.body` as never)}
          title={translate(`shell.startup.${kind}.title` as never)}
        />
      );
    }
    return (
      <LoadFailedState
        scene={offline ? "offline" : "server-error"}
        action={
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button
              className="pointer-coarse:h-11"
              onClick={onRetry}
              type="button"
              variant="outline"
            >
              {translate("core.actions.retry")}
            </Button>
            {signOut}
          </div>
        }
        data-testid="startup-error"
        description={translate(
          offline
            ? "shell.startup.offline.body"
            : "shell.startup.organizationError.body",
        )}
        title={translate(
          offline
            ? "shell.startup.offline.title"
            : "shell.startup.organizationError.title",
        )}
        variant="region"
      />
    );
  }

  return (
    <div aria-busy="true" data-testid="startup-pending">
      {phase === "quiet" ? null : (
        <div data-testid="startup-skeleton">
          <RouteSkeleton pathname={location.pathname} />
          {phase === "slow"
            ? (
              <p role="status" className="m-0 text-sm text-muted-foreground">
                {translate("shell.startup.slow")}
              </p>
            )
            : null}
        </div>
      )}
    </div>
  );
}
