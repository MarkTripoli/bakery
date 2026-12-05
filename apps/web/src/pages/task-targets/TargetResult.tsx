import { useId } from "react";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { RunArtifactsLink } from "../RunArtifactsLink.tsx";
import type { TargetChoice } from "./choice.ts";
import { type useTargetChoice, useTargetSave } from "./use-target-choice.ts";

type Open = Extract<TargetChoice, { kind: "choose" }>;

function SaveChoices(
  { taskId, fileId, choice, online }: {
    readonly taskId: string;
    readonly fileId: string;
    readonly choice: Open;
    readonly online: boolean;
  },
) {
  const { translate: t } = useI18n();
  const navigate = useNavigate();
  const { phase, save, retry } = useTargetSave(taskId);
  const locked = !online || phase === "saving" || phase === "unknown";
  const next = choice.current + 1;
  if (phase === "forbidden") {
    return (
      <>
        <div data-ui-region="target-outcome">
          <UI.InlineNotice tone="error">
            {t("tasks.target.forbidden", { name: choice.name })}
          </UI.InlineNotice>
        </div>
        <RunArtifactsLink label={t("tasks.target.seeResult")} />
      </>
    );
  }
  const reason = phase === "movedAgain"
    ? t("tasks.target.movedAgain", {
      name: choice.name,
      number: choice.current,
    })
    : phase === "failed" || !choice.moved
    ? t("tasks.target.notSaved", { name: choice.name })
    : choice.base === null
    ? t("tasks.target.movedUnlisted", {
      name: choice.name,
      current: choice.current,
    })
    : t("tasks.target.moved", {
      name: choice.name,
      base: choice.base,
      current: choice.current,
    });
  return (
    <>
      <UI.Text>{t("tasks.target.approved")}</UI.Text>
      <div
        aria-atomic="true"
        aria-live="polite"
        data-ui-region="target-outcome"
        role="status"
      >
        <UI.InlineNotice
          role="none"
          tone="warning"
          action={phase === "unknown"
            ? (
              <UI.Button disabled={!online} onClick={retry} variant="secondary">
                {t("core.actions.retry")}
              </UI.Button>
            )
            : undefined}
        >
          {phase === "unknown" ? t("tasks.target.unknown") : reason}
        </UI.InlineNotice>
      </div>
      <UI.Inline variant="actions">
        <UI.Button
          disabled={locked}
          onClick={() => save("next_version_anyway", choice.currentVersionId)}
          variant="primary"
        >
          {choice.moved
            ? t("tasks.target.saveAnyway", { number: next })
            : t("tasks.target.saveNext", { number: next })}
        </UI.Button>
        <UI.Button
          disabled={locked}
          onClick={() => save("new_file", choice.currentVersionId)}
          variant="outline"
        >
          {t("tasks.target.saveNew")}
        </UI.Button>
        {choice.moved && (
          <UI.Button
            disabled={locked}
            onClick={() =>
              void navigate({
                to: "/tasks/new",
                search: {
                  file: fileId,
                  version: choice.currentVersionId,
                  from: taskId,
                },
              })}
            variant="quiet"
          >
            {t("tasks.target.startAgain", { number: choice.current })}
          </UI.Button>
        )}
      </UI.Inline>
    </>
  );
}

export function TargetResult(
  { taskId, read, online }: {
    readonly taskId: string;
    readonly read: ReturnType<typeof useTargetChoice>;
    readonly online: boolean;
  },
) {
  const { translate: t } = useI18n();
  const headingId = useId();
  const { choice, target, failed, retry } = read;
  if (failed) {
    return (
      <UI.InlineNotice
        tone="error"
        action={
          <UI.Button onClick={retry} variant="secondary">
            {t("core.actions.retry")}
          </UI.Button>
        }
      >
        {t("tasks.target.unread")}
      </UI.InlineNotice>
    );
  }
  if (
    target === null || choice.kind === "quiet" ||
    choice.kind === "movedBeforeApproval"
  ) return null;
  if (choice.kind === "savedUnseen") {
    return (
      <div data-ui-region="target-outcome">
        <UI.Text>{t("tasks.target.savedUnseen")}</UI.Text>
      </div>
    );
  }
  if (choice.kind === "savedVersion" || choice.kind === "savedFile") {
    return (
      <div data-ui-region="target-outcome">
        <UI.Text>
          <RouterLink
            params={{ versionId: choice.versionId }}
            to="/files/versions/$versionId"
          >
            {choice.kind === "savedVersion"
              ? t("tasks.target.savedVersion", {
                name: choice.name,
                number: choice.number,
              })
              : t("tasks.target.savedFile", { name: choice.name })}
          </RouterLink>
        </UI.Text>
      </div>
    );
  }
  return (
    <UI.Stack
      aria-labelledby={headingId}
      data-ui-region="target-result"
      gap="compact"
      role="region"
    >
      <UI.Heading id={headingId} level="section">
        {t("tasks.target.heading")}
      </UI.Heading>
      {choice.kind === "choose"
        ? (
          <SaveChoices
            choice={choice}
            fileId={target.fileId}
            online={online}
            taskId={taskId}
          />
        )
        : (
          <>
            <div data-ui-region="target-outcome">
              <UI.InlineNotice tone="warning">
                {choice.kind === "trashed"
                  ? t("tasks.target.trashed", { name: choice.name })
                  : choice.kind === "unseen"
                  ? t("tasks.target.unseen")
                  : t("tasks.target.removed")}
              </UI.InlineNotice>
            </div>
            <UI.Inline gap="standard">
              {choice.kind === "trashed" && (
                <RouterLink to="/files">
                  {t("tasks.target.openFiles")}
                </RouterLink>
              )}
              <RunArtifactsLink label={t("tasks.target.seeResult")} />
            </UI.Inline>
          </>
        )}
    </UI.Stack>
  );
}
