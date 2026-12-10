import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { SESSION_REVOKE_PATH } from "../app/auth-paths.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

export type OtherSession = {
  readonly id: string;
  /** Picks the row glyph; derived from the recorded user agent. */
  readonly device: "desktop" | "phone";
  /** The device label — the recorded user agent, or the "unknown" fallback. */
  readonly title: string;
  /** Already-formatted "Last active …" hint. */
  readonly description: string;
};

export type SessionsSettingsScreenProps = {
  readonly state: "loading" | "ready" | "error";
  /** `ready` only: every session other than this device's, newest first. */
  readonly others: readonly OtherSession[];
  /** A session was just signed out, so the page opens with the notice. */
  readonly revoked: boolean;
  /** Retries the session list query (`error`). */
  readonly onRetry: () => void;
  /** "Sign out all other sessions". */
  readonly onRevokeOthers: () => void;
};

export function SessionsSettingsScreen(
  { onRetry, onRevokeOthers, others, revoked, state }:
    SessionsSettingsScreenProps,
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <UI.SettingsContent data-testid="sessions-settings">
      <UI.PageHeader
        actions={state === "ready" && others.length > 0
          ? (
            <UI.Button onClick={onRevokeOthers} variant="secondary">
              {translate("auth.sessions.revokeOthers")}
            </UI.Button>
          )
          : undefined}
        description={translate("auth.settings.sessions.description")}
        flush
        heroActions
        title={translate("auth.sessions.title")}
        variant="list"
      />
      {revoked
        ? (
          <UI.InlineNotice tone="success">
            {translate("auth.sessions.revoked")}
          </UI.InlineNotice>
        )
        : null}
      {state === "loading"
        ? (
          <UI.Panel>
            <LoadingArea>
              <UI.Stack data-testid="sessions-loading" gap="compact">
                <UI.Skeleton shape="row" />
                <UI.Skeleton shape="row" />
              </UI.Stack>
            </LoadingArea>
          </UI.Panel>
        )
        : state === "error"
        ? (
          <UI.Panel>
            <LoadFailed
              action={
                <UI.Button onClick={onRetry} variant="secondary">
                  {translate("core.actions.retry")}
                </UI.Button>
              }
              data-testid="sessions-error"
              description={translate("problems.UNKNOWN.description")}
              page={false}
              title={translate("shell.states.errorTitle")}
              variant="region"
            />
          </UI.Panel>
        )
        : (
          <>
            <UI.Panel padding="flush">
              <UI.Stack
                aria-label={translate("auth.sessions.title")}
                gap="none"
                role="list"
              >
                <div role="listitem">
                  <UI.SettingsIndexRow
                    data-testid="sessions-current"
                    description={translate(
                      "auth.settings.sessions.thisDeviceCaption",
                    )}
                    icon={<UI.IconGlyph name="computer" size="large" />}
                    summary={
                      <UI.Badge tone="success">
                        {translate("auth.sessions.current")}
                      </UI.Badge>
                    }
                    title={translate("auth.settings.sessions.thisDevice")}
                  />
                </div>
                {others.map((session) => (
                  <div key={session.id} role="listitem">
                    <UI.SettingsIndexRow
                      actions={
                        <UI.Button
                          onClick={() =>
                            void navigate({
                              search: { session: session.id },
                              to: SESSION_REVOKE_PATH,
                            })}
                          variant="destructive-quiet"
                        >
                          {translate("auth.sessions.revoke")}
                        </UI.Button>
                      }
                      data-testid="sessions-other"
                      description={session.description}
                      icon={
                        <UI.IconGlyph
                          name={session.device === "phone"
                            ? "phone"
                            : "computer"}
                          size="large"
                        />
                      }
                      title={session.title}
                    />
                  </div>
                ))}
              </UI.Stack>
            </UI.Panel>
            {others.length === 0
              ? (
                <UI.InlineNotice tone="neutral">
                  {translate("auth.settings.sessions.emptyNotice")}
                </UI.InlineNotice>
              )
              : null}
          </>
        )}
    </UI.SettingsContent>
  );
}
