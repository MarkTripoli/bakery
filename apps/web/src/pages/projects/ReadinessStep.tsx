import { Fragment, type ReactNode } from "react";
import { type LinkProps, useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type {
  RepositoryProfileResponse,
  RepositoryResponse,
} from "../../api/client.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea, useOffline } from "../../shell/offline-read.tsx";
import {
  CHECK_NAME_KEYS,
  CHECK_REASON_KEYS,
  type CheckOutcome,
  type CheckResult,
  GROUPED_CHECK,
  isBlocking,
  missingTools,
  resultOrder,
  type SkipReason,
} from "./check-state.ts";
import { CHECK_HOSTS_CARD } from "./CheckHostsCard.tsx";
import { isHostName } from "./check-hosts-state.ts";
import { isCheckMade } from "./repository-state.ts";
import { LINK_SLOT, withLink } from "../with-link.tsx";
import type { CheckInfo } from "./use-check-view.ts";
import { type StartFailureKind, useStartCheck } from "./use-readiness-check.ts";

const SHOWN_FILES = 3;
const SHOWN_SKIPPED_FILES = 5;

const SKIP_REASON_KEYS = {
  symlink: "symlink",
  submodule: "submodule",
  too_large: "tooLarge",
  over_limit: "overLimit",
} as const satisfies Record<SkipReason, string>;

const START_FAILURE_ACTIONS: Partial<
  Record<
    StartFailureKind,
    Readonly<{ to: NonNullable<LinkProps["to"]>; label: string }>
  >
> = {
  noMachineLinked: {
    to: "/machines/new",
    label: "projects.repository.check.startFailure.action.addMachine",
  },
  noMachineReady: {
    to: "/machines",
    label: "projects.repository.check.startFailure.action.openMachines",
  },
  sourceUnreadable: {
    to: "/settings/organization/integrations",
    label: "projects.repository.check.startFailure.action.openIntegrations",
  },
};

/**
 * The readiness check, step 3 of a repository's setup (design-ux, #65): run
 * it, see it progress, and read what did not pass and what to do about it. The
 * check shown is the one the address names (`?check=`); the page knows of no
 * other, and says "not checked yet" rather than guess.
 */
export function ReadinessStep(
  { repository, info, profiles, active, canManage, needsCheck, onStarted }:
    Readonly<{
      repository: RepositoryResponse;
      /** Every version of the settings, to tell whether the checked one was saved by the check. */
      profiles: readonly RepositoryProfileResponse[];
      /** What is known about the check the address names (shared with the page header). */
      info: CheckInfo;
      active: RepositoryProfileResponse | null;
      canManage: boolean;
      /** A person's version is in use over one a check made, so the check's evidence no longer applies. */
      needsCheck: boolean;
      onStarted: (checkId: string) => void;
    }>,
) {
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const offline = useConnectivity() === "offline";
  const disconnected = useOffline();
  const archived = repository.archivedAt !== null;
  const starter = useStartCheck(repository, onStarted);
  const navigate = useNavigate();
  const startFailureAction = (kind: StartFailureKind) => {
    const target = START_FAILURE_ACTIONS[kind];
    return target === undefined ? undefined : (
      <UI.Button
        variant="secondary"
        onClick={() => void navigate({ to: target.to })}
      >
        {translate(target.label as never)}
      </UI.Button>
    );
  };
  const { view } = info;
  // A version created after the check began was saved by it (the server saves
  // the next version when a check runs, and puts it in use if the check passes).
  const checked = info.observedRevision === null
    ? undefined
    : profiles.find((profile) => profile.revision === info.observedRevision);
  const savedByCheck = checked !== undefined && info.checkCreatedAt !== null &&
    Date.parse(checked.createdAt) >= Date.parse(info.checkCreatedAt);

  const when = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(value));
  const machine = (outcome: CheckOutcome) =>
    translate("projects.repository.check.machine" as never, {
      system: translate(
        `projects.repository.check.system.${outcome.host.os}` as never,
      ),
      architecture: outcome.host.architecture,
    });

  const inFlight = view.kind === "waiting" || view.kind === "running";
  const canStart = canManage && !offline && !archived && active !== null &&
    !inFlight && !starter.pending;
  // The check's action is a button at the end of the step's line, label-wide;
  // full width in the step's detail only on a phone.
  const run = (label: string, primary: boolean) => (
    <UI.Button
      variant={primary ? "primary" : "quiet"}
      disabled={!canStart}
      loading={starter.pending}
      onClick={() => void starter.start()}
    >
      {starter.pending
        ? translate("projects.repository.check.starting" as never)
        : label}
    </UI.Button>
  );
  const again = translate("projects.repository.check.again" as never);

  const status = (
    value: "done" | "todo" | "unknown",
  ) => translate(`projects.repository.status.${value}` as never);

  const nameOf = (result: CheckResult) =>
    translate(
      `projects.repository.check.name.${
        CHECK_NAME_KEYS[result.template]
      }` as never,
    );
  const hostsLink = (
    <UI.Link
      variant="sentence"
      href={`#${CHECK_HOSTS_CARD}`}
      onClick={(event) => {
        event.preventDefault();
        const card = globalThis.document.querySelector(
          `[data-testid="${CHECK_HOSTS_CARD}"]`,
        );
        card?.scrollIntoView({ block: "start" });
        focusAfterPaint(() =>
          card?.querySelector("button, [data-check-hosts-note]")
        );
      }}
    >
      {translate("projects.repository.hosts.title" as never)}
    </UI.Link>
  );
  const reasonOf = (result: CheckResult, outcome: CheckOutcome): ReactNode => {
    const blocked = result.reason === "blocked_host"
      ? (result.blockedHosts ?? []).filter(isHostName)
      : null;
    const sentence = blocked !== null
      ? translate(
        (blocked.length === 0
          ? "projects.repository.check.reason.networkBlocked"
          : "projects.repository.check.reason.blockedHost") as never,
        {
          check: nameOf(result),
          hosts: blocked.join(", "),
          count: blocked.length,
          link: LINK_SLOT,
        },
      )
      : result.reason === "tool_missing"
      ? (() => {
        const tools = missingTools(outcome.host);
        return tools.length === 0
          ? translate(
            "projects.repository.check.reason.toolMissingUnknown" as never,
          )
          : translate("projects.repository.check.reason.toolMissing" as never, {
            tools: tools.join(", "),
          });
      })()
      : translate(
        `projects.repository.check.reason.${
          CHECK_REASON_KEYS[result.reason]
        }` as never,
      );
    // An optional check that did not pass says what that costs: nothing.
    const text = result.required
      ? sentence
      : `${sentence} ${
        translate("projects.repository.check.reason.optionalSuffix" as never)
      }`;
    return blocked === null ? text : withLink(text, hostsLink);
  };
  const fileList = (paths: readonly string[], count: number) =>
    count <= SHOWN_FILES
      ? paths.join(", ")
      : translate("projects.repository.check.group.filesMore" as never, {
        shown: paths.slice(0, SHOWN_FILES).join(", "),
        count: count - SHOWN_FILES,
      });
  const groupedRow = (
    result: CheckResult,
    outcome: CheckOutcome,
  ):
    | Readonly<
      {
        name: string;
        text: string;
        paths: readonly string[];
        count: number;
        reasons?: ReadonlyMap<string, SkipReason>;
      }
    >
    | null => {
    const { paths, count } = outcome.files.get(result.id) ??
      { paths: [], count: 0 };
    if (result.id === GROUPED_CHECK.overflow) {
      return {
        name: translate(
          "projects.repository.check.group.overflow.name" as never,
        ),
        text: translate(
          "projects.repository.check.group.overflow.text" as never,
        ),
        paths: [],
        count: 0,
      };
    }
    if (paths.length === 0) return null;
    if (result.id === GROUPED_CHECK.skippedScripts) {
      return {
        name: translate(
          "projects.repository.check.group.skippedScripts.name" as never,
          { count },
        ),
        text: translate(
          "projects.repository.check.group.skippedScripts.text" as never,
        ),
        paths,
        count,
        reasons: outcome.skipped,
      };
    }
    const key = result.id === GROUPED_CHECK.unreadable
      ? "unreadable"
      : result.id === GROUPED_CHECK.scripts
      ? "scripts"
      : null;
    if (key === null) return null;
    return {
      name: translate(
        `projects.repository.check.group.${key}.name` as never,
        { count },
      ),
      text: translate(
        `projects.repository.check.group.${key}.text` as never,
        { files: fileList(paths, count) },
      ),
      paths,
      count,
    };
  };
  const skippedFile = (
    path: string,
    reasons: ReadonlyMap<string, SkipReason>,
  ) => {
    const reason = reasons.get(path);
    const text = translate(
      `projects.repository.check.skipped.${
        reason === undefined ? "unrecorded" : SKIP_REASON_KEYS[reason]
      }` as never,
    );
    const Layout = phone ? UI.Stack : UI.Inline;
    return (
      <div key={path} role="listitem" data-testid="skipped-file">
        <Layout gap="compact">
          <UI.DataText variant="code" state="wrapped">{path}</UI.DataText>
          <UI.Text variant="muted">{text}</UI.Text>
        </Layout>
      </div>
    );
  };
  const skippedFiles = (
    grouped: Readonly<
      {
        paths: readonly string[];
        count: number;
        reasons: ReadonlyMap<string, SkipReason>;
      }
    >,
  ) => (
    <UI.Stack gap="compact" role="list">
      {grouped.paths.slice(0, SHOWN_SKIPPED_FILES).map((path) =>
        skippedFile(path, grouped.reasons)
      )}
      {grouped.paths.length > SHOWN_SKIPPED_FILES
        ? (
          <UI.Disclosure
            variant="row"
            summary={translate(
              "projects.repository.check.group.showAll" as never,
            )}
          >
            <UI.Stack gap="compact" role="list">
              {grouped.paths.slice(SHOWN_SKIPPED_FILES).map((path) =>
                skippedFile(path, grouped.reasons)
              )}
              {grouped.count > grouped.paths.length
                ? (
                  <div role="listitem">
                    <UI.Text variant="muted">
                      {translate(
                        "projects.repository.check.group.listCut" as never,
                        { shown: grouped.paths.length, count: grouped.count },
                      )}
                    </UI.Text>
                  </div>
                )
                : null}
            </UI.Stack>
          </UI.Disclosure>
        )
        : null}
    </UI.Stack>
  );
  const badges = (result: CheckResult) =>
    result.id === GROUPED_CHECK.scripts && !result.required
      ? (
        <UI.Badge tone="neutral">
          {translate("projects.repository.check.group.notRunYet" as never)}
        </UI.Badge>
      )
      : (
        <>
          <UI.Badge tone="neutral">
            {translate(
              (result.required
                ? "projects.repository.check.required"
                : "projects.repository.check.optional") as never,
            )}
          </UI.Badge>
          {result.id === GROUPED_CHECK.skippedScripts
            ? null
            : (
              <UI.Badge tone={isBlocking(result) ? "danger" : "warning"}>
                {translate(
                  `projects.repository.check.outcome.${result.status}` as never,
                )}
              </UI.Badge>
            )}
        </>
      );
  const failedList = (outcome: CheckOutcome): ReactNode => {
    const rows = outcome.checks.filter((result) => result.status !== "passed")
      .sort((a, b) => resultOrder(a) - resultOrder(b));
    if (rows.length === 0) return undefined;
    return (
      <UI.Stack
        gap="compact"
        role="list"
        aria-label={translate(
          "projects.repository.check.resultsLabel" as never,
        )}
        data-testid="check-results"
      >
        {rows.map((result) => {
          const grouped = groupedRow(result, outcome);
          return (
            <div key={result.id} role="listitem" data-check-id={result.id}>
              <UI.Stack gap="compact">
                <UI.Inline gap="compact">
                  <UI.Text variant="strong">
                    {grouped?.name ?? nameOf(result)}
                  </UI.Text>
                  {badges(result)}
                </UI.Inline>
                <UI.Text variant="muted">
                  {grouped?.text ?? reasonOf(result, outcome)}
                </UI.Text>
                {grouped?.reasons !== undefined
                  ? skippedFiles({ ...grouped, reasons: grouped.reasons })
                  : grouped !== null && grouped.count > SHOWN_FILES
                  ? (
                    <UI.Disclosure
                      summary={translate(
                        "projects.repository.check.group.showAll" as never,
                      )}
                    >
                      <UI.Stack gap="compact" role="list">
                        {grouped.paths.map((path) => (
                          <div key={path} role="listitem">
                            <UI.Text variant="muted">{path}</UI.Text>
                          </div>
                        ))}
                        {grouped.count > grouped.paths.length
                          ? (
                            <div role="listitem">
                              <UI.Text variant="muted">
                                {translate(
                                  "projects.repository.check.group.listCut" as never,
                                  {
                                    shown: grouped.paths.length,
                                    count: grouped.count,
                                  },
                                )}
                              </UI.Text>
                            </div>
                          )
                          : null}
                      </UI.Stack>
                    </UI.Disclosure>
                  )
                  : null}
              </UI.Stack>
            </div>
          );
        })}
      </UI.Stack>
    );
  };

  // What the step says and does, by what is known about the check.
  let stepStatus: "done" | "failed" | "running" | "upcoming" | "unknown" =
    "upcoming";
  let label = status("todo");
  let summary: ReactNode;
  let detail: ReactNode;
  let next: ReactNode; // the primary action, placed by `phone`
  let quiet: ReactNode; // a text action at the end of the line
  const runningCheckSettled = starter.failure?.kind === "inspectionInFlight" &&
    !inFlight && view.kind !== "loading" && view.kind !== "none";
  const notice = starter.failure === null || runningCheckSettled
    ? null
    : (
      <UI.InlineNotice
        role="alert"
        tone="error"
        action={startFailureAction(starter.failure.kind)}
      >
        {translate(
          `projects.repository.check.startFailure.${starter.failure.kind}` as never,
          { requestId: starter.failure.requestId ?? "" },
        )}
      </UI.InlineNotice>
    );

  if (active === null) {
    summary = translate("projects.repository.step.check.blocked" as never);
  } else if (view.kind === "none" && isCheckMade(active.config)) {
    // A version a check made is in use: that check passed. Its time and machine
    // are not on the version, so only that is said.
    stepStatus = "done";
    label = status("done");
    summary = translate("projects.repository.check.passedEarlier" as never, {
      version: active.revision,
    });
    quiet = run(again, false);
  } else if (view.kind === "none") {
    stepStatus = "running";
    // A person's version is in use over one a check made: say so, not "run the check to see".
    summary = translate(
      (needsCheck
        ? "projects.repository.check.settingsChanged"
        : "projects.repository.step.check.todo") as never,
    );
    next = canManage
      ? run(translate("projects.repository.check.run" as never), true)
      : undefined;
    detail = canManage ? undefined : (
      <UI.Text variant="muted">
        {translate("projects.repository.check.adminOnly" as never)}
      </UI.Text>
    );
  } else if (view.kind === "waiting" || view.kind === "running") {
    stepStatus = "running";
    summary = view.kind === "waiting"
      ? translate("projects.repository.check.queued" as never)
      : translate("projects.repository.check.running" as never, {
        when: when(view.startedAt),
      });
  } else if (view.kind === "loading") {
    stepStatus = disconnected ? "unknown" : "running";
    label = status(disconnected ? "unknown" : "todo");
    summary = (
      <LoadingArea>
        {translate("projects.repository.check.loading" as never)}
      </LoadingArea>
    );
  } else if (view.kind === "unreadable") {
    stepStatus = "unknown";
    label = status("unknown");
    summary = translate("projects.repository.check.unreadable" as never);
    quiet = (
      <UI.Button
        variant="quiet"
        onClick={info.refetch}
      >
        {translate("projects.repository.check.retry" as never)}
      </UI.Button>
    );
  } else if (view.kind === "unavailable") {
    stepStatus = "unknown";
    label = status("unknown");
    summary = translate("projects.repository.check.unavailable" as never);
    next = run(again, true);
  } else if (view.kind === "failed" || view.kind === "canceled") {
    stepStatus = "failed";
    summary = translate(
      (view.kind === "failed"
        ? "projects.repository.check.failed"
        : "projects.repository.check.canceled") as never,
    );
    next = run(again, true);
  } else if (
    info.observedRevision !== null && info.observedRevision < active.revision
  ) {
    // The result is for an older version of the settings than the one in use.
    stepStatus = needsCheck ? "running" : "unknown";
    label = status(needsCheck ? "todo" : "unknown");
    summary = needsCheck
      ? translate("projects.repository.check.settingsChanged" as never)
      : translate("projects.repository.check.otherVersion" as never, {
        checked: info.observedRevision,
        current: active.revision,
      });
    next = run(again, true);
  } else if (view.kind === "result") {
    const { outcome } = view;
    let note: ReactNode;
    if (outcome.ready) {
      stepStatus = "done";
      label = status("done");
      summary = translate("projects.repository.check.passed" as never, {
        count: outcome.required,
        when: when(outcome.observedAt),
        machine: machine(outcome),
      });
      quiet = run(again, false);
      note = savedByCheck && info.observedRevision === active.revision
        ? (
          <UI.Text variant="muted" data-testid="check-saved">
            {translate("projects.repository.check.savedInUse" as never, {
              version: active.revision,
            })}
          </UI.Text>
        )
        : undefined;
    } else {
      stepStatus = "failed";
      summary = translate("projects.repository.check.notReady" as never, {
        blocking: outcome.blocking,
        required: outcome.required,
        when: when(outcome.observedAt),
        machine: machine(outcome),
      });
      next = run(again, true);
    }
    const list = failedList(outcome);
    // A check that did not pass publishes the version it checked and leaves the
    // one in use alone; say so, so a newer version number is not a surprise.
    const notInUse = info.observedRevision !== null &&
        info.observedRevision > active.revision
      ? (
        <UI.Text variant="muted" data-testid="check-not-in-use">
          {translate(
            (savedByCheck
              ? "projects.repository.check.notInUse"
              : checked === undefined
              ? "projects.repository.check.notInUseHidden"
              : "projects.repository.check.notInUseBare") as never,
            { checked: info.observedRevision, current: active.revision },
          )}
        </UI.Text>
      )
      : null;
    const lastPassed = !outcome.ready && repository.lastPassedAt != null &&
        repository.lastPassedProfileRevision != null
      ? (
        <UI.Text variant="muted" data-testid="check-last-passed">
          {translate("projects.repository.check.lastPassed" as never, {
            when: when(repository.lastPassedAt),
            version: repository.lastPassedProfileRevision,
          })}
        </UI.Text>
      )
      : null;
    const parts = [notInUse, lastPassed, note, list].filter((part) =>
      part !== undefined && part !== null
    );
    detail = parts.length === 0
      ? undefined
      : parts.length === 1
      ? parts[0]
      : (
        <UI.Stack gap="compact">
          {parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)}
        </UI.Stack>
      );
  }

  const body = [phone ? next : undefined, notice, detail].filter((part) =>
    part !== undefined && part !== null && part !== false
  );
  return (
    <UI.StepItem
      data-testid="setup-check"
      status={stepStatus}
      statusLabel={label}
      title={translate("projects.repository.step.check.title" as never)}
      summary={summary}
      action={phone ? quiet : next ?? quiet}
    >
      {body.length === 0 ? undefined : (
        body.map((part, index) => <Fragment key={index}>{part}</Fragment>)
      )}
    </UI.StepItem>
  );
}
