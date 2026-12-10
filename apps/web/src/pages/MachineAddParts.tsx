import type { ReactNode } from "react";
import { formatList, type Translator } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useCopiedFlash } from "../app/use-copied-flash.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { settingsCrumb } from "../shell/settings-crumb.tsx";
import { MACHINES_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import type { AddProgress } from "./machine-add.ts";
import {
  type AddCheck,
  type CheckState,
  timeLeft,
} from "./machine-add-checks.ts";
import type { CodingAgent } from "./machine-state.ts";

export function AddFrame(
  { children, subtitle, testId, title }: {
    children: ReactNode;
    subtitle?: string;
    testId: string;
    title: string;
  },
) {
  const { translate } = useI18n();
  return (
    <>
      <ShellActiveNavigation id="machines" />
      <ShellSlot name="breadcrumbs">
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            settingsCrumb(translate("shell.states.settingsTitle")),
            {
              href: MACHINES_HOME,
              label: translate("shell.navigation.machines"),
            },
            { label: title },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid={testId}>
        <UI.PageHeader
          flush
          variant="list"
          title={title}
          {...(subtitle === undefined ? {} : { subtitle })}
        />
        {children}
      </UI.SettingsContent>
    </>
  );
}

export function CopyBox(
  { code, copyLabel, label, secret = false, translate }: {
    code: string;
    copyLabel: string;
    label: string;
    secret?: boolean;
    translate: Translator;
  },
) {
  const [copied, setCopied] = useCopiedFlash();
  return (
    <UI.Stack gap="compact">
      {secret ? <UI.SetupKey>{code}</UI.SetupKey> : (
        <UI.CodeBlock
          code={code}
          language="bash"
          variant="command"
          state="overflowing"
          role="region"
          aria-label={label}
        />
      )}
      <UI.Inline gap="compact">
        <UI.Button
          variant="secondary"
          aria-label={copied ? undefined : copyLabel}
          onClick={() => {
            void (async () => {
              try {
                await navigator.clipboard.writeText(code);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            })();
          }}
        >
          {translate(
            (copied
              ? "machines.wizard.copied"
              : "machines.wizard.copy") as never,
          )}
        </UI.Button>
      </UI.Inline>
    </UI.Stack>
  );
}

const MARK: Readonly<
  Record<CheckState, "upcoming" | "running" | "done" | "failed" | "unknown">
> = {
  waiting: "upcoming",
  checking: "running",
  passed: "done",
  failed: "failed",
  notChecked: "unknown",
};

export function AddChecks(
  { checks, onSignIn, translate }: {
    checks: readonly AddCheck[];
    onSignIn: (agent: CodingAgent) => void;
    translate: Translator;
  },
) {
  const { locale } = useI18n();
  const names = (list: readonly CodingAgent[]) =>
    formatList(
      list.map((agent) => translate(`machines.agent.${agent}` as never)),
      locale,
    );
  const say = (key: string, values?: Record<string, string | number>) =>
    translate(`machines.add.${key}` as never, values as never);
  return (
    <UI.StepList label={say("step3")} data-testid="machine-add-checks">
      {checks.map((check) => {
        const word = say(`state.${check.state}`);
        const [first, ...others] = check.needSignIn;
        return (
          <UI.StepItem
            key={check.id}
            status={MARK[check.state]}
            statusLabel={word}
            title={say(`check.${check.id}`)}
            summary={check.agents.length > 0 ? names(check.agents) : undefined}
            action={<UI.Text variant="muted">{word}</UI.Text>}
            data-check={check.id}
          >
            {check.noAgents ? say("found.noneHelp") : null}
            {first
              ? (
                <UI.Stack gap="compact">
                  <UI.Text>
                    {say("found.needSignIn", {
                      count: check.needSignIn.length,
                      names: names(check.needSignIn),
                    })}
                  </UI.Text>
                  {others.length === 0
                    ? (
                      <UI.Inline gap="compact">
                        <UI.Button
                          variant="quiet"
                          onClick={() => onSignIn(first)}
                        >
                          {translate(
                            "machines.wizard.install.signInButton" as never,
                            { agent: names([first]) },
                          )}
                        </UI.Button>
                      </UI.Inline>
                    )
                    : null}
                </UI.Stack>
              )
              : null}
          </UI.StepItem>
        );
      })}
    </UI.StepList>
  );
}

function footerLine(
  progress: AddProgress | null,
  name: string,
  translate: Translator,
): string {
  return translate(
    `machines.add.footer.${progress?.kind ?? "waiting"}` as never,
    { name },
  );
}

export function AddFooter(
  { expiresAt, name, now, onCancel, onDone, doneEnabled, progress, translate }:
    {
      expiresAt: string | null;
      name: string;
      now: number;
      onCancel: (() => void) | null;
      onDone: () => void;
      doneEnabled: boolean;
      progress: AddProgress | null;
      translate: Translator;
    },
) {
  const kind = progress?.kind ?? "waiting";
  const left = expiresAt !== null && kind === "waiting"
    ? timeLeft(expiresAt, now)
    : null;
  return (
    <UI.Inline
      variant="between"
      gap="standard"
      data-testid="machine-add-footer"
    >
      <UI.Stack gap="compact">
        <UI.Inline gap="compact" data-line="status">
          {kind === "waiting" || kind === "checking" ? <UI.Spinner /> : null}
          <UI.Text
            variant="muted"
            role="status"
            aria-live="polite"
            data-testid="machine-add-status"
          >
            {footerLine(progress, name, translate)}
          </UI.Text>
        </UI.Inline>
        {left === null || left.kind === "none"
          ? null
          : (
            <UI.Text variant="muted" data-testid="machine-add-left">
              {left.kind === "minutes"
                ? translate("machines.add.left.minutes" as never, {
                  minutes: left.minutes,
                })
                : translate("machines.add.left.clock" as never, {
                  clock: left.clock,
                })}
            </UI.Text>
          )}
      </UI.Stack>
      <UI.Inline variant="actions" gap="compact">
        {onCancel === null
          ? null
          : (
            <UI.Button variant="secondary" onClick={onCancel}>
              {translate("machines.wizard.cancel" as never)}
            </UI.Button>
          )}
        <UI.Button
          variant="primary"
          disabled={!doneEnabled}
          onClick={onDone}
        >
          {translate("machines.add.done" as never)}
        </UI.Button>
      </UI.Inline>
    </UI.Inline>
  );
}
