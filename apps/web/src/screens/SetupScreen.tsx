import { useId } from "react";
import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SIGN_IN_PATH } from "../app/auth-paths.ts";
import { useAuthEntryProps } from "./auth-brand.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

export type SetupScreenProps = {
  readonly state: "probing" | "default" | "ready" | "unavailable";
  readonly onContinue: () => void;
  readonly onRetry: () => void;
  readonly onBackToSignIn: () => void;
};

export function SetupScreen(
  { onBackToSignIn, onContinue, onRetry, state }: SetupScreenProps,
) {
  const { translate } = useI18n();
  const entry = useAuthEntryProps();
  const loadingHeadingId = useId();

  if (state === "probing") {
    return (
      <UI.AuthEntry {...entry}>
        <LoadingArea>
          <UI.VisuallyHidden as="div">
            <UI.Heading id={loadingHeadingId} level="page" tabIndex={-1}>
              {translate("shell.states.loadingTitle")}
            </UI.Heading>
          </UI.VisuallyHidden>
          <UI.Stack
            aria-labelledby={loadingHeadingId}
            data-testid="setup-loading"
            gap="spacious"
            role="status"
          >
            <UI.Stack gap="compact">
              <UI.Skeleton shape="text" />
              <UI.Skeleton shape="text" />
              <UI.Skeleton shape="text" />
            </UI.Stack>
            <UI.Stack gap="compact">
              <UI.Skeleton shape="text" />
              <UI.Skeleton shape="text" />
              <UI.Skeleton shape="text" />
            </UI.Stack>
            <UI.Skeleton shape="row" />
          </UI.Stack>
        </LoadingArea>
      </UI.AuthEntry>
    );
  }

  if (state === "unavailable") {
    return (
      <UI.AuthEntry {...entry}>
        <UI.Stack data-testid="setup-unavailable" gap="spacious">
          <UI.AuthHeading
            description={translate("auth.signIn.unavailableDescription")}
            title={translate("auth.signIn.unavailableTitle")}
          />
          <UI.AlertBanner tone="warning">
            {translate("auth.signIn.unavailable")}
          </UI.AlertBanner>
          <UI.Button onClick={onRetry}>
            {translate("auth.signIn.tryAgain")}
          </UI.Button>
          <UI.Link
            href={SIGN_IN_PATH}
            onClick={(event) => {
              event.preventDefault();
              onBackToSignIn();
            }}
          >
            {translate("auth.setup.backToSignIn")}
          </UI.Link>
        </UI.Stack>
      </UI.AuthEntry>
    );
  }

  const ready = state === "ready";
  return (
    <UI.AuthEntry {...entry}>
      <UI.AuthHeading
        data-testid={ready ? "setup-ready" : "setup-default"}
        description={translate(
          ready ? "auth.setup.readyDescription" : "auth.bootstrap.description",
        )}
        title={translate(
          ready ? "auth.setup.readyTitle" : "auth.bootstrap.title",
        )}
      />
      {ready
        ? (
          <UI.Button onClick={onContinue}>
            {translate("auth.setup.continueToSignIn")}
          </UI.Button>
        )
        : (
          <UI.InlineNotice tone="information">
            {translate("auth.setup.instructionsNotice")}
          </UI.InlineNotice>
        )}
      {ready ? null : (
        <UI.Button onClick={onBackToSignIn} variant="secondary">
          {translate("auth.setup.backToSignIn")}
        </UI.Button>
      )}
    </UI.AuthEntry>
  );
}
