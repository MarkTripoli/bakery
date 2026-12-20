import type { ReactNode } from "react";
import { formatList, type Translator } from "@bakery/i18n";
import { Loader2Icon } from "lucide-react";
import { CodeBlock, SetupKey } from "@/components/ui/code-block";
import { SettingsContent } from "@/components/ui/page-header";
import { PageHero } from "@/components/ui/page-hero";
import { StepItem, StepList } from "@/components/ui/step-list";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { SkillCrumbs } from "@/components/skills/skill-layout";
import { useCopiedFlash } from "../app/use-copied-flash.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { MACHINES_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import type { AddProgress } from "./machine-add.ts";
import {
  type AddCheck,
  type CheckState,
  type StepPhase,
  timeLeft,
} from "./machine-add-checks.ts";
import type { CodingAgent } from "./machine-state.ts";
import {
  StartupFailureLine,
  type StartupFailureFacts,
} from "./StartupFailureLine.tsx";

export function stepStatusLabel(
  translate: Translator,
  n: number,
  phase: StepPhase,
): string {
  return translate(`machines.add.stepStatus.${phase}` as never, { n } as never);
}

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
        <SkillCrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: MACHINES_HOME,
              label: translate("shell.navigation.machines"),
            },
            { label: title },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid={testId}>
        <PageHero title={title} lead={subtitle} />
        {children}
      </SettingsContent>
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
    <div className="flex flex-col gap-2">
      {secret ? <SetupKey>{code}</SetupKey> : (
        <CodeBlock
          code={code}
          language="bash"
          variant="command"
          role="region"
          aria-label={label}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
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
        </Button>
      </div>
    </div>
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
    <StepList label={say("step3")} data-testid="machine-add-checks">
      {checks.map((check) => {
        const word = say(`state.${check.state}`);
        const [first, ...others] = check.needSignIn;
        return (
          <StepItem
            key={check.id}
            status={MARK[check.state]}
            statusLabel={word}
            title={say(`check.${check.id}`)}
            summary={check.agents.length > 0 ? names(check.agents) : undefined}
            action={<span className="text-sm text-foreground/70">{word}</span>}
            data-check={check.id}
          >
            {check.noAgents ? say("found.noneHelp") : null}
            {check.id === "gitShell" && check.state === "failed"
              ? say("found.gitShellHelp")
              : null}
            {first
              ? (
                <div className="flex flex-col gap-2">
                  <p className="text-sm">
                    {say("found.needSignIn", {
                      count: check.needSignIn.length,
                      names: names(check.needSignIn),
                    })}
                  </p>
                  {others.length === 0
                    ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => onSignIn(first)}
                        >
                          {translate(
                            "machines.wizard.install.signInButton" as never,
                            { agent: names([first]) },
                          )}
                        </Button>
                      </div>
                    )
                    : null}
                </div>
              )
              : null}
          </StepItem>
        );
      })}
    </StepList>
  );
}

function footerKind(
  progress: AddProgress | null,
  checks: readonly AddCheck[],
): AddProgress["kind"] {
  const kind = progress?.kind ?? "waiting";
  return kind === "ready" && checks.some((check) => check.state === "failed")
    ? "attention"
    : kind;
}

export function AddFooter(
  {
    expiresAt,
    name,
    now,
    onCancel,
    onDone,
    doneEnabled,
    progress,
    checks,
    openHref,
    started,
    startupFailure,
    translate,
  }: {
    expiresAt: string | null;
    name: string;
    now: number;
    onCancel: (() => void) | null;
    onDone: () => void;
    doneEnabled: boolean;
    progress: AddProgress | null;
    checks: readonly AddCheck[];
    openHref: string | null;
    started: boolean;
    startupFailure?: StartupFailureFacts | null;
    translate: Translator;
  },
) {
  const kind = footerKind(progress, checks);
  const left = expiresAt !== null && kind === "waiting"
    ? timeLeft(expiresAt, now)
    : null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-4"
      data-testid="machine-add-footer"
    >
      <div className="flex flex-col gap-2">
        {started
          ? (
            <div
              className="flex flex-wrap items-center gap-2"
              data-line="status"
            >
              {kind === "waiting" || kind === "checking"
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              <p
                className="text-sm text-foreground/70"
                role="status"
                aria-live="polite"
                data-testid="machine-add-status"
              >
                {translate(`machines.add.footer.${kind}` as never, { name })}
                {kind === "attention" && openHref !== null
                  ? (
                    <>
                      {" "}
                      <InlineLink href={openHref}>
                        {translate("machines.add.open" as never, { name })}
                      </InlineLink>
                    </>
                  )
                  : null}
              </p>
            </div>
          )
          : null}
        {startupFailure !== null && startupFailure !== undefined &&
            (kind === "waiting" || kind === "expired")
          ? (
            <StartupFailureLine
              failure={startupFailure}
              testId="machine-add-startup-failure"
              translate={translate}
            />
          )
          : null}
        {left === null || left.kind === "none" ? null : (
          <p
            className="text-sm text-foreground/70"
            data-testid="machine-add-left"
          >
            {left.kind === "minutes"
              ? translate("machines.add.left.minutes" as never, {
                minutes: left.minutes,
              })
              : translate("machines.add.left.clock" as never, {
                clock: left.clock,
              })}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {onCancel === null
          ? null
          : (
            <Button type="button" variant="outline" onClick={onCancel}>
              {translate("machines.wizard.cancel" as never)}
            </Button>
          )}
        <Button
          type="button"
          variant="default"
          disabled={!doneEnabled}
          onClick={onDone}
        >
          {translate("machines.add.done" as never)}
        </Button>
      </div>
    </div>
  );
}
