import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type { TaskTarget } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { taskTargetQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { RunArtifactsLink } from "../RunArtifactsLink.tsx";

function Unsaved({ target }: { readonly target: TaskTarget }) {
  const { translate: t } = useI18n();
  const headingId = useId();
  const moved = target.fileState === "present" &&
    target.currentVersionId !== target.baseVersionId;
  return (
    <UI.Stack
      aria-labelledby={headingId}
      data-testid="target-result"
      gap="compact"
      role="region"
    >
      <UI.Heading id={headingId} level="section">
        {t("tasks.target.heading")}
      </UI.Heading>
      <UI.InlineNotice tone="warning">
        {target.fileName === null
          ? t("tasks.target.unsavedUnnamed")
          : t("tasks.target.unsaved", { name: target.fileName })}
        {moved ? ` ${t("tasks.target.unsavedMoved")}` : null}
      </UI.InlineNotice>
      <RunArtifactsLink label={t("tasks.target.seeResult")} />
    </UI.Stack>
  );
}

export function TargetResult(
  { taskId, enabled }: {
    readonly taskId: string;
    readonly enabled: boolean;
  },
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const read = useQuery({
    ...taskTargetQueryOptions(api, scope, taskId),
    enabled: enabled && scope.organizationId !== null,
  });
  if (read.isError && read.data === undefined) {
    return (
      <UI.InlineNotice
        tone="error"
        action={
          <UI.Button onClick={() => void read.refetch()} variant="secondary">
            {t("core.actions.retry")}
          </UI.Button>
        }
      >
        {t("tasks.target.unread")}
      </UI.InlineNotice>
    );
  }
  return read.data?.state === "needs_choice"
    ? <Unsaved target={read.data} />
    : null;
}
