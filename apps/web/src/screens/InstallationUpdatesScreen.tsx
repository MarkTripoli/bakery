import type { ReactNode } from "react";
import {
  DataText,
  Notice,
  PageFrame,
  PageTitle,
  Panel,
} from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { DataTable, StackedRow } from "@/components/ui/data-table";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import type {
  InstallationUncertainActions,
  InstallationUpdateStatus,
} from "../api/client.ts";
import { ReferenceLink } from "../app/ReferenceLink.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { AdministratorsOnly } from "./AdministratorsOnly.tsx";
import {
  failureNotice,
  joinPunctuation,
  previousFact,
  runningFact,
  slot,
  splitSlots,
  type UpdateRow,
} from "./updates/update-history.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { RadioGroup } from "@/components/ui/radio-group";
import { RadioChoice } from "./settings-kit/choices.tsx";
import { CodeText } from "./settings-kit/code-text.tsx";
import { DismissibleNotice } from "./settings-kit/dismissible-notice.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";

export type UpdatesScreenState = "loading" | "error" | "notFound" | "ready";
export type UpdatePolicyValue = "go_back" | "ask";

export type UpdatePolicyForm = {
  readonly value: UpdatePolicyValue | null;
  readonly dirty: boolean;
  readonly saving: boolean;

  readonly lock: "held" | "paused" | null;
  readonly problem: "conflict" | "failed" | null;
  readonly saved: boolean;
};

export type InstallationUpdatesScreenProps = {
  readonly state: UpdatesScreenState;
  readonly status: InstallationUpdateStatus | null;
  readonly history: {
    readonly state: "loading" | "error" | "ready";
    readonly rows: readonly UpdateRow[];
    readonly hasMore: boolean;
    readonly loadingMore: boolean;
  };
  readonly uncertain: InstallationUncertainActions | null;
  readonly policy: UpdatePolicyForm;
  readonly dismissing: boolean;

  readonly dismissFailed: boolean;

  readonly uncertainFailed: boolean;
  readonly onRetry: () => void;
  readonly onRetryUncertain: () => void;
  readonly onRetryHistory: () => void;
  readonly onLoadMore: () => void;
  readonly onPolicyChange: (value: UpdatePolicyValue) => void;
  readonly onSave: () => void;
  readonly onSavedShown: () => void;
  readonly onDismiss: (id: string) => void;
  readonly onOpenRestore: () => void;
};

const HELD_SECTION = "installation-updates-held";

type SlotNode = (after: string) => ReactNode;

function Sentence(
  { text, nodes }: {
    readonly text: string;
    readonly nodes: Readonly<Record<string, SlotNode | null>>;
  },
) {
  return (
    <>
      {joinPunctuation(splitSlots(text)).map((part, index) =>
        "slot" in part
          ? (
            <span key={index}>
              {nodes[part.slot]?.(part.after) ?? part.after}
            </span>
          )
          : <span key={index}>{part.text}</span>
      )}
    </>
  );
}

const COMMIT_DIGEST = /^[0-9a-f]{12,}$/i;

function Release(
  { id, after = "" }: { readonly id: string; readonly after?: string },
) {
  return (
    <ReferenceLink
      kind="release"
      label={COMMIT_DIGEST.test(id) ? undefined : id}
      trailing={after}
      value={id}
    />
  );
}

function releaseNode(id: string | null): SlotNode | null {
  return id === null ? null : (after) => <Release after={after} id={id} />;
}

function Command(
  { children, after = "" }: {
    readonly children: string;
    readonly after?: string;
  },
) {
  return <CodeText after={after}>{children}</CodeText>;
}

export function InstallationUpdatesScreen(
  props: InstallationUpdatesScreenProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const { state, status } = props;
  const dateTime = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(iso));
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );

  if (state === "notFound") {
    return (
      <AdministratorsOnly
        body="installation.updates.notFound.body"
        page="installation-updates"
        title="installation.updates.notFound.title"
      />
    );
  }

  return (
    <PageFrame data-page="installation-updates" wide>
      <PageTitle
        subtitle={translate("installation.updates.description")}
        title={translate("installation.updates.title")}
      />
      {state === "loading"
        ? (
          <LoadingArea page>
            <Panel>
              <SkeletonRows
                label={translate("installation.updates.loading")}
                className="gap-4"
                rows={4}
              />
            </Panel>
          </LoadingArea>
        )
        : state === "error" || status === null
        ? (
          <Panel>
            <LoadFailed
              action={
                <Button
                  onClick={props.onRetry}
                  type="button"
                  variant="outline"
                >
                  {translate("core.actions.retry")}
                </Button>
              }
              data-span="column"
              title={translate("installation.updates.error")}
            />
          </Panel>
        )
        : (
          <>
            <FailureNotice
              dateTime={dateTime}
              dismissing={props.dismissing}
              onDismiss={props.onDismiss}
              status={status}
            />
            {props.dismissFailed
              ? (
                <Notice
                  data-result="dismiss-failed"
                  role="alert"
                  tone="error"
                >
                  {translate("installation.updates.notice.dismissFailed")}
                </Notice>
              )
              : null}
            <Facts date={date} status={status} />
            <Held
              date={date}
              failed={props.uncertainFailed}
              onRetry={props.onRetryUncertain}
              uncertain={props.uncertain}
            />
            <Policy {...props} />
            <History {...props} dateTime={dateTime} />
          </>
        )}
    </PageFrame>
  );
}

function FailureNotice(
  { status, dismissing, onDismiss, dateTime }: {
    readonly status: InstallationUpdateStatus;
    readonly dismissing: boolean;
    readonly onDismiss: (id: string) => void;
    readonly dateTime: (iso: string) => string;
  },
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const failure = status.lastFailure;
  const when = (iso: string) =>
    translate("installation.updates.notice.when", { date: dateTime(iso) });
  if (!status.healthy) {
    const stayed = failure !== null && failure.kind === "decided_stay" &&
      failure.fromRelease === status.runningRelease;
    const nodes = {
      release: (after: string) => (
        <Release after={after} id={status.runningRelease} />
      ),
      command: (after: string) => (
        <Command after={after}>bakery-release status</Command>
      ),
    };
    const stayNodes = {
      command: (after: string) => (
        <Command after={after}>bakery-release rollback</Command>
      ),
    };
    return (
      <Notice
        data-notice="not-healthy"
        role="alert"
        title={translate("installation.updates.notHealthy.title")}
        tone="error"
      >
        <div className="flex flex-col gap-1">
          <p className="m-0">
            <Sentence
              nodes={nodes}
              text={translate("installation.updates.notHealthy.body", {
                release: slot("release"),
                command: slot("command"),
              })}
            />
          </p>
          {stayed
            ? (
              <p className="m-0">
                <Sentence
                  nodes={stayNodes}
                  text={translate(
                    failure.by === null
                      ? "installation.updates.notHealthy.stayNobody"
                      : "installation.updates.notHealthy.stay",
                    {
                      when: when(failure.at),
                      by: failure.by ?? "",
                      command: slot("command"),
                    },
                  )}
                />
              </p>
            )
            : null}
        </div>
      </Notice>
    );
  }
  const notice = failureNotice(failure);
  if (failure === null || notice === null) return null;
  const nodes = {
    from: releaseNode(failure.fromRelease),
    to: releaseNode(failure.toRelease),
    command: (after: string) => (
      <Command after={after}>
        {failure.kind === "interrupted"
          ? "bakery-release recover"
          : "bakery-release rollback"}
      </Command>
    ),
  };
  const values = {
    from: slot("from"),
    to: slot("to"),
    command: slot("command"),
    by: failure.by ?? "",
    when: when(failure.at),
  };
  return (
    <Notice
      action={
        <BusyButton
          busy={dismissing}
          className={phone ? "w-full" : undefined}
          onClick={() => onDismiss(failure.id)}
          type="button"
          variant="outline"
        >
          {translate("installation.updates.notice.dismiss")}
        </BusyButton>
      }
      data-failure={failure.kind}
      role="status"
      title={<Sentence nodes={nodes} text={translate(notice.title, values)} />}
      tone={notice.tone}
    >
      <p className="m-0">
        <Sentence nodes={nodes} text={translate(notice.body, values)} />
      </p>
    </Notice>
  );
}

function Facts(
  { status, date }: {
    readonly status: InstallationUpdateStatus;
    readonly date: (iso: string) => string;
  },
) {
  const { translate } = useI18n();
  const running = runningFact(status);
  const previous = previousFact(status);
  return (
    <Panel
      data-section="facts"
      title={translate("installation.updates.facts.title")}
    >
      <DescriptionList labels="quiet">
        <DescriptionItem
          action={
            <ToneBadge tone={status.healthy ? "success" : "danger"}>
              {translate(
                status.healthy
                  ? "installation.updates.facts.healthy"
                  : "installation.updates.facts.notHealthy",
              )}
            </ToneBadge>
          }
          data-fact="running"
          description={
            <Sentence
              nodes={{
                release: (after: string) => (
                  <Release after={after} id={running.release} />
                ),
              }}
              text={translate(running.key, {
                release: slot("release"),
                since: running.since === null ? "" : date(running.since),
              })}
            />
          }
          title={translate("installation.updates.facts.running")}
        />
        <DescriptionItem
          data-fact="previous"
          description={previous.key ===
              "installation.updates.facts.previousNone"
            ? translate(previous.key)
            : (
              <Sentence
                nodes={{
                  release: (after: string) => (
                    <Release after={after} id={previous.release} />
                  ),
                }}
                text={translate(previous.key, {
                  release: slot("release"),
                  to: date(previous.to),
                  from: "from" in previous ? date(previous.from) : "",
                })}
              />
            )}
          title={translate("installation.updates.facts.previous")}
        />
        <DescriptionItem
          data-fact="started"
          description={
            <Sentence
              nodes={{
                command: (after: string) => (
                  <Command after={after}>bakery-release deploy</Command>
                ),
              }}
              text={translate("installation.updates.facts.startedValue", {
                command: slot("command"),
              })}
            />
          }
          title={translate("installation.updates.facts.started")}
        />
      </DescriptionList>
    </Panel>
  );
}

function Hint({ children }: { readonly children: ReactNode }) {
  return <p className="m-0 text-sm text-muted-foreground">{children}</p>;
}

function Policy(props: InstallationUpdatesScreenProps) {
  const { translate } = useI18n();
  const { policy } = props;
  if (policy.value === null) return null;
  const locked = policy.lock !== null;
  const disabled = locked || policy.saving;
  const choices = [
    {
      value: "go_back" as const,
      label: "installation.updates.policy.goBack" as const,
      description: "installation.updates.policy.goBack.description" as const,
    },
    {
      value: "ask" as const,
      label: "installation.updates.policy.ask" as const,
      description: "installation.updates.policy.ask.description" as const,
    },
  ];
  const saved = choices.find((choice) => choice.value === policy.value) ??
    choices[0]!;
  return (
    <Panel
      data-section="policy"
      title={translate("installation.updates.policy.title")}
    >
      {locked
        ? (
          <>
            <DescriptionList labels="quiet">
              <DescriptionItem
                action={policy.lock === "held"
                  ? (
                    <Button
                      onClick={props.onOpenRestore}
                      type="button"
                      variant="outline"
                    >
                      {translate("installation.updates.policy.heldLink")}
                    </Button>
                  )
                  : undefined}
                actionPlacement="below"
                data-policy-locked={policy.lock}
                description={translate(saved.description)}
                title={translate(saved.label)}
              />
            </DescriptionList>
            <Hint>
              {translate(
                policy.lock === "held"
                  ? "installation.updates.policy.lockedHeld"
                  : "installation.updates.policy.lockedPaused",
              )}
            </Hint>
          </>
        )
        : (
          <RadioGroup
            aria-label={translate("installation.updates.policy.title")}
            className="flex flex-col gap-2"
            disabled={disabled}
            name="update-failure-policy"
            onValueChange={(value) => {
              const choice = choices.find((entry) => entry.value === value);
              if (choice) props.onPolicyChange(choice.value);
            }}
            value={policy.value}
          >
            {choices.map((choice) => (
              <RadioChoice
                description={translate(choice.description)}
                disabled={disabled}
                key={choice.value}
                label={translate(choice.label)}
                value={choice.value}
              />
            ))}
          </RadioGroup>
        )}
      <Hint>{translate("installation.updates.policy.help")}</Hint>
      {!locked && (policy.dirty || policy.saving)
        ? (
          <div className="flex flex-wrap gap-2">
            <BusyButton
              busy={policy.saving}
              data-action="save-policy"
              disabled={disabled}
              onClick={props.onSave}
              type="button"
            >
              {translate("installation.updates.policy.save")}
            </BusyButton>
          </div>
        )
        : null}
      {policy.saved
        ? (
          <DismissibleNotice
            autoDismiss
            data-result="saved"
            dismissLabel="Dismiss notification"
            onDismiss={props.onSavedShown}
          >
            {translate("installation.updates.policy.saved")}
          </DismissibleNotice>
        )
        : null}
      {policy.problem === null ? null : (
        <Notice
          data-result={policy.problem}
          role="alert"
          tone={policy.problem === "conflict" ? "warning" : "error"}
        >
          {translate(
            policy.problem === "conflict"
              ? "installation.updates.policy.conflict"
              : "installation.updates.policy.failed",
          )}
        </Notice>
      )}
    </Panel>
  );
}

function History(
  props: InstallationUpdatesScreenProps & {
    readonly dateTime: (iso: string) => string;
  },
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const { history, dateTime } = props;
  const what = (row: UpdateRow) => {
    const event = row.event;
    return (
      <Sentence
        nodes={{
          from: releaseNode(event.fromRelease),
          to: releaseNode(event.toRelease),
          command: (after: string) => (
            <Command after={after}>bakery-release recover</Command>
          ),
        }}
        text={translate(row.what, {
          from: slot("from"),
          to: slot("to"),
          command: slot("command"),
          by: event.by ?? "",
          detail: event.detail ?? "",
        })}
      />
    );
  };
  const by = (row: UpdateRow) => translate(row.by, { by: row.event.by ?? "" });
  const badge = (row: UpdateRow) => (
    <ToneBadge tone={row.tone}>{translate(row.result)}</ToneBadge>
  );
  return (
    <Panel
      data-section="history"
      title={translate("installation.updates.history.title")}
    >
      {history.state === "loading"
        ? (
          <LoadingArea>
            <SkeletonRows
              label={translate("installation.updates.loading")}
              rows={5}
            />
          </LoadingArea>
        )
        : history.state === "error" && history.rows.length === 0
        ? (
          <Notice
            action={
              <Button
                onClick={props.onRetryHistory}
                type="button"
                variant="outline"
              >
                {translate("core.actions.retry")}
              </Button>
            }
            role="alert"
            tone="error"
          >
            {translate("installation.updates.history.error")}
          </Notice>
        )
        : history.rows.length === 0
        ? (
          <SettingsEmpty
            description={translate("installation.updates.history.empty.body")}
            headingLevel={3}
            title={translate("installation.updates.history.empty.title")}
          />
        )
        : phone
        ? (
          <div className="flex flex-col">
            {history.rows.map((row) => (
              <StackedRow
                data-event={row.event.id}
                flush
                key={row.event.id}
                status={badge(row)}
                title={dateTime(row.event.at)}
                titleLines="wrap"
              >
                <span>{what(row)}</span>
                <span className="text-xs text-muted-foreground">{by(row)}</span>
              </StackedRow>
            ))}
          </div>
        )
        : (
          <DataTable
            caption={translate("installation.updates.history.title")}
            captionHidden
            columns={[
              {
                id: "when",
                header: translate("installation.updates.history.when"),
                width: "20%",
                cell: (row) => dateTime(row.event.at),
              },
              {
                id: "what",
                header: translate("installation.updates.history.what"),
                cell: what,
              },
              {
                id: "result",
                header: translate("installation.updates.history.result"),
                width: "16%",
                cell: badge,
              },
              {
                id: "by",
                header: translate("installation.updates.history.by"),
                width: "20%",
                cell: by,
              },
            ]}
            getRowAttributes={(row) => ({ "data-event": row.event.id })}
            getRowKey={(row) => row.event.id}
            rows={[...history.rows]}
            state="ready"
          />
        )}
      {history.state === "error" && history.rows.length > 0
        ? (
          <Notice
            action={
              <Button
                data-paged-retry="updates"
                onClick={props.onLoadMore}
                type="button"
                variant="outline"
              >
                {translate("core.actions.retry")}
              </Button>
            }
            data-result="history-more-failed"
            role="alert"
            tone="error"
          >
            {translate("installation.updates.history.moreError")}
          </Notice>
        )
        : null}
      {history.hasMore &&
          !(history.state === "error" && history.rows.length > 0)
        ? (
          <div className="flex flex-wrap gap-2">
            <BusyButton
              busy={history.loadingMore}
              data-paged-more="updates"
              onClick={props.onLoadMore}
              type="button"
              variant="outline"
            >
              {translate("installation.updates.history.loadMore")}
            </BusyButton>
          </div>
        )
        : null}
    </Panel>
  );
}

function Held(
  { uncertain, date, failed, onRetry }: {
    readonly uncertain: InstallationUncertainActions | null;
    readonly date: (iso: string) => string;
    readonly failed: boolean;
    readonly onRetry: () => void;
  },
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const title = translate("installation.updates.held.title");
  if (failed) {
    return (
      <Panel data-section="held" id={HELD_SECTION} title={title}>
        <Notice
          action={
            <Button onClick={onRetry} type="button" variant="outline">
              {translate("core.actions.retry")}
            </Button>
          }
          data-result="held-failed"
          role="alert"
          tone="error"
        >
          {translate("installation.updates.held.error")}
        </Notice>
      </Panel>
    );
  }
  if (uncertain === null || uncertain.total === 0) return null;
  return (
    <Panel data-section="held" id={HELD_SECTION} title={title}>
      <p className="m-0 text-sm text-muted-foreground">
        {translate("installation.updates.held.body", {
          count: uncertain.total,
        })}
      </p>
      {phone
        ? (
          <div className="flex flex-col">
            {uncertain.kinds.map((row) => (
              <StackedRow
                data-held={row.operation}
                flush
                key={row.operation}
                title={row.operation}
                titleLines="wrap"
              >
                <span className="text-xs text-muted-foreground">
                  {translate("installation.updates.held.row", {
                    count: row.count,
                    date: date(row.since),
                  })}
                </span>
              </StackedRow>
            ))}
          </div>
        )
        : (
          <DataTable
            caption={title}
            captionHidden
            columns={[
              {
                id: "action",
                header: translate("installation.updates.held.action"),
                cell: (row) => <DataText>{row.operation}</DataText>,
              },
              {
                id: "count",
                header: translate("installation.updates.held.count"),
                width: "20%",
                cell: (row) => row.count,
              },
              {
                id: "since",
                header: translate("installation.updates.held.since"),
                width: "25%",
                cell: (row) => date(row.since),
              },
            ]}
            getRowKey={(row) => row.operation}
            rows={[...uncertain.kinds]}
            state="ready"
          />
        )}
    </Panel>
  );
}
