import type { MessageKey } from "@bakery/i18n";
import type { NowCard, ReleaseEnvironment, ReleaseView } from "./model.ts";

type Translate = (
  key: MessageKey,
  values?: Record<string, string | number>,
) => string;

type ReleaseNow = Extract<NowCard, { kind: "release" }>;

export type ReleaseCopy = Readonly<{
  title: string;
  body: string;
  action: "goBack" | "tell" | "chooseNext" | null;
}>;

export function environmentWord(
  t: Translate,
  environment: ReleaseEnvironment,
  capital = false,
): string {
  return t(
    `tasks.delivery.release.${
      capital ? "envCap" : "env"
    }.${environment}` as MessageKey,
  );
}

export function releaseTone(
  now: ReleaseNow,
): "information" | "success" | "warning" | "error" {
  if (now.rollbackFailed) return "error";
  switch (now.status) {
    case "healthy":
      return "success";
    case "degraded":
    case "unknown":
      return "warning";
    case "failed":
      return "error";
    case "queued":
    case "deploying":
    case "verifying":
    case "rolling_back":
    case "rolled_back":
      return "information";
  }
}

export function releaseCopy(
  t: Translate,
  now: ReleaseNow,
  shortCommit: (sha: string) => string,
): ReleaseCopy {
  const environment = environmentWord(t, now.environment);
  const capital = environmentWord(t, now.environment, true);
  const previous = now.previousCommitSha === null
    ? t("tasks.delivery.release.previousFallback")
    : shortCommit(now.previousCommitSha);
  if (now.rollbackFailed) {
    return {
      title: t("tasks.delivery.release.rollbackFailed.title"),
      body: t("tasks.delivery.release.rollbackFailed.body", {
        environment: capital,
      }),
      action: null,
    };
  }
  switch (now.status) {
    case "queued":
    case "deploying":
    case "verifying":
      return {
        title: t("tasks.delivery.release.releasing.title", { environment }),
        body: t("tasks.delivery.release.releasing.body"),
        action: null,
      };
    case "healthy":
      return {
        title: t("tasks.delivery.release.healthy.title"),
        body: "",
        action: "chooseNext",
      };
    case "degraded":
      return {
        title: t("tasks.delivery.release.degraded.title", { environment }),
        body: now.goBack === "offer"
          ? t("tasks.delivery.release.restore", { commit: previous })
          : t(
            now.goBack === "viewer"
              ? "tasks.delivery.release.degraded.bodyViewer"
              : "tasks.delivery.release.degraded.body",
            { commit: previous },
          ),
        action: now.goBack === "offer" ? "goBack" : null,
      };
    case "failed":
      return {
        title: t("tasks.delivery.release.failed.title", { environment }),
        body: now.goBack === "offer"
          ? [
            t("tasks.delivery.release.failed.body"),
            t("tasks.delivery.release.restore", { commit: previous }),
          ].join(" ")
          : [
            t("tasks.delivery.release.failed.body"),
            t("tasks.delivery.now.nextStep"),
          ].join(" "),
        action: now.goBack === "offer" ? "goBack" : "tell",
      };
    case "unknown":
      return {
        title: t("tasks.delivery.release.unknown.title", { environment }),
        body: t("tasks.delivery.release.unknown.body"),
        action: null,
      };
    case "rolling_back":
      return {
        title: t("tasks.delivery.release.goingBack.title", {
          commit: previous,
        }),
        body: "",
        action: null,
      };
    case "rolled_back":
      return {
        title: t("tasks.delivery.release.wentBack.title", {
          commit: previous,
        }),
        body: "",
        action: null,
      };
  }
}

export type ReleaseDetails = Readonly<{
  thisRelease: string;
  before: string | null;
}>;

export function releaseDetails(
  t: Translate,
  release: ReleaseView,
  shortCommit: (sha: string) => string,
): ReleaseDetails {
  const environment = environmentWord(t, release.environment);
  return {
    thisRelease: t("tasks.delivery.release.details.thisValue", {
      commit: shortCommit(release.commitSha),
      environment,
    }),
    before: release.previousCommitSha === null
      ? null
      : t("tasks.delivery.release.details.beforeValue", {
        commit: shortCommit(release.previousCommitSha),
        environment,
      }),
  };
}
