import { useId } from "react";
import { AuthButton, AuthLink } from "../components/auth/auth-controls.tsx";
import {
  AuthFrame,
  AuthHeading,
  AuthHiddenHeading,
  AuthLoadingRows,
  AuthNotice,
  AuthStack,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SIGN_IN_PATH } from "../app/auth-paths.ts";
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
  const loadingHeadingId = useId();

  if (state === "probing") {
    return (
      <AuthFrame>
        <LoadingArea>
          <AuthHiddenHeading id={loadingHeadingId}>
            {translate("shell.states.loadingTitle")}
          </AuthHiddenHeading>
          <AuthLoadingRows
            aria-labelledby={loadingHeadingId}
            data-testid="setup-loading"
            role="status"
            rows={3}
          />
        </LoadingArea>
      </AuthFrame>
    );
  }

  if (state === "unavailable") {
    return (
      <AuthFrame>
        <AuthStack data-testid="setup-unavailable">
          <AuthHeading
            description={translate("auth.signIn.unavailableDescription")}
            title={translate("auth.signIn.unavailableTitle")}
          />
          <AuthNotice tone="warning">
            {translate("auth.signIn.unavailable")}
          </AuthNotice>
          <AuthButton onClick={onRetry} type="button">
            {translate("auth.signIn.tryAgain")}
          </AuthButton>
          <AuthLink
            href={SIGN_IN_PATH}
            onClick={(event) => {
              event.preventDefault();
              onBackToSignIn();
            }}
            standalone
          >
            {translate("auth.setup.backToSignIn")}
          </AuthLink>
        </AuthStack>
      </AuthFrame>
    );
  }

  const ready = state === "ready";
  return (
    <AuthFrame>
      <AuthHeading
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
          <AuthButton onClick={onContinue} type="button">
            {translate("auth.setup.continueToSignIn")}
          </AuthButton>
        )
        : (
          <>
            <AuthNotice tone="information">
              {translate("auth.setup.instructionsNotice")}
            </AuthNotice>
            <AuthButton
              onClick={onBackToSignIn}
              type="button"
              variant="outline"
            >
              {translate("auth.setup.backToSignIn")}
            </AuthButton>
          </>
        )}
    </AuthFrame>
  );
}
