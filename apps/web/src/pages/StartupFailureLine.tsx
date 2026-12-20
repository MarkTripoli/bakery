import type { Translator } from "@bakery/i18n";
import { ArtifactNotice } from "./ArtifactPublish.tsx";

export type StartupFailureFacts = Readonly<{
  code: string;
  path: string | null;
  message: string;
  fixStep: string;
}>;

export function StartupFailureLine(
  { failure, testId, translate }: {
    failure: StartupFailureFacts;
    testId: string;
    translate: Translator;
  },
) {
  const reason = failure.path === null
    ? translate("machines.startupFailure.reason" as never, {
      message: failure.message,
    })
    : translate("machines.startupFailure.missingPath" as never, {
      path: failure.path,
    });
  return (
    <ArtifactNotice tone="error" data-testid={testId}>
      {reason} {failure.fixStep}
    </ArtifactNotice>
  );
}
