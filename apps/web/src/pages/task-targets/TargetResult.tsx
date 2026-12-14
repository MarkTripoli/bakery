import { useId } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { RunArtifactsLink } from "../RunArtifactsLink.tsx";
import { Notice } from "../task-conversation/Notice.tsx";
import type { TargetChoice } from "./choice.ts";
import type { useTargetChoice, useTargetSave } from "./use-target-choice.ts";

const TEXT = "text-sm text-foreground";
const TOUCH = "pointer-coarse:h-11";

type Open = Extract<TargetChoice, { kind: "choose" }>;

type Save = ReturnType<typeof useTargetSave>;

function SaveChoices(
  { taskId, fileId, choice, online, saving }: {
    readonly saving: Save;
    readonly taskId: string;
    readonly fileId: string;
    readonly choice: Open;
    readonly online: boolean;
  },
) {
  const { translate: t } = useI18n();
  const navigate = useNavigate();
  const { phase, save, retry } = saving;
  const locked = !online || phase === "saving" || phase === "unknown";
  const next = choice.current + 1;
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
      <p className={TEXT}>{t("tasks.target.approved")}</p>
      <div
        aria-atomic="true"
        aria-live="polite"
        data-ui-region="target-outcome"
        role="status"
      >
        <Notice
          role="none"
          tone="warning"
          action={phase === "unknown"
            ? (
              <Button
                variant="outline"
                size="sm"
                className={TOUCH}
                disabled={!online}
                onClick={retry}
              >
                {t("core.actions.retry")}
              </Button>
            )
            : undefined}
        >
          {phase === "unknown" ? t("tasks.target.unknown") : reason}
        </Notice>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          className={TOUCH}
          disabled={locked}
          onClick={() => save("next_version_anyway", choice.currentVersionId)}
        >
          {choice.moved
            ? t("tasks.target.saveAnyway", { number: next })
            : t("tasks.target.saveNext", { number: next })}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className={TOUCH}
          disabled={locked}
          onClick={() => save("new_file", choice.currentVersionId)}
        >
          {t("tasks.target.saveNew")}
        </Button>
        {choice.moved && (
          <Button
            variant="ghost"
            size="sm"
            className={TOUCH}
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
          >
            {t("tasks.target.startAgain", { number: choice.current })}
          </Button>
        )}
      </div>
    </>
  );
}

export function TargetResult(
  { taskId, read, online, saving }: {
    readonly saving: Save;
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
      <Notice
        tone="error"
        action={
          <Button
            variant="outline"
            size="sm"
            className={TOUCH}
            onClick={retry}
          >
            {t("core.actions.retry")}
          </Button>
        }
      >
        {t("tasks.target.unread")}
      </Notice>
    );
  }
  if (
    target === null || choice.kind === "quiet" ||
    choice.kind === "movedBeforeApproval"
  ) return null;
  const arrival = saving.phase === "landed"
    ? { role: "status", "aria-live": "polite" } as const
    : {};
  if (choice.kind === "savedUnseen") {
    return (
      <div {...arrival} data-ui-region="target-outcome">
        <p className={TEXT}>{t("tasks.target.savedUnseen")}</p>
      </div>
    );
  }
  if (choice.kind === "savedVersion" || choice.kind === "savedFile") {
    return (
      <div {...arrival} data-ui-region="target-outcome">
        <p className={TEXT}>
          <RouterLink
            params={{ versionId: choice.versionId }}
            to="/files/versions/$versionId"
            {...IN_NEW_TAB}
          >
            {choice.kind === "savedVersion"
              ? t("tasks.target.savedVersion", {
                name: choice.name,
                number: choice.number,
              })
              : t("tasks.target.savedFile", { name: choice.name })}
            <OpensInNewTab />
          </RouterLink>
        </p>
      </div>
    );
  }
  const refusedName = choice.kind === "readOnly" ||
      (choice.kind === "choose" && saving.phase === "forbidden")
    ? choice.name
    : null;
  return (
    <section
      aria-labelledby={headingId}
      data-ui-region="target-result"
      className="flex flex-col items-start gap-2"
    >
      <h2 id={headingId} className="text-sm font-medium text-foreground">
        {t("tasks.target.heading")}
      </h2>
      {choice.kind === "choose" && refusedName === null
        ? (
          <SaveChoices
            choice={choice}
            fileId={target.fileId}
            online={online}
            saving={saving}
            taskId={taskId}
          />
        )
        : (
          <>
            <div data-ui-region="target-outcome">
              <Notice tone={refusedName === null ? "warning" : "error"}>
                {refusedName !== null
                  ? t("tasks.target.forbidden", { name: refusedName })
                  : choice.kind === "trashed"
                  ? t("tasks.target.trashed", { name: choice.name })
                  : choice.kind === "unseen"
                  ? t("tasks.target.unseen")
                  : t("tasks.target.removed")}
              </Notice>
            </div>
            {choice.kind !== "unseen" && (
              <RunArtifactsLink label={t("tasks.target.seeResult")} />
            )}
          </>
        )}
    </section>
  );
}
