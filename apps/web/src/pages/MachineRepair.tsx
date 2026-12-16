import { useState } from "react";
import { Loader2Icon } from "lucide-react";
import type { Translator } from "@bakery/i18n";
import { SettingsSection } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { type AddProgress, STILL_WAITING_AFTER_MS } from "./machine-add.ts";
import { type CommandRelease, MachineCommand } from "./MachineCommand.tsx";
import type { EnrollmentInput } from "./machine-wizard.ts";
import type { MachineSystem } from "./machine-systems.ts";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { SetupInstructions } from "./SetupInstructions.tsx";
import {
  isUnprovenWithSteps,
  UnprovenSystemNotice,
} from "./UnprovenSystemNotice.tsx";

export type RepairIssued =
  & CommandRelease
  & Readonly<{
    enrollmentId: string;
    enrollmentToken: string;
    command: string;
    expiresAt: string;
    issuedAt: number;
  }>;

type RepairedMachine = {
  name: string;
  os: string;
  architecture: string;
  slots: number;
  capabilities?: unknown;
};

function repairInput(machine: RepairedMachine): EnrollmentInput {
  return {
    name: machine.name,
    os: machine.os as MachineSystem,
    architecture: machine.architecture,
    capabilities: Array.isArray(machine.capabilities)
      ? machine.capabilities.filter((value): value is string =>
        typeof value === "string"
      )
      : [],
    slots: machine.slots,
  };
}

export function MachineRepair(
  { machine, issued, expired, now, offline, onNewCommand, translate }: {
    machine: RepairedMachine;
    issued: RepairIssued;
    expired: boolean;
    now: number;
    offline: boolean;
    onNewCommand: () => void;
    translate: Translator;
  },
) {
  const [byHand, setByHand] = useState(false);
  const input = repairInput(machine);
  const unproven = isUnprovenWithSteps(machine.os, machine.architecture);
  const steps = byHand || unproven;
  const newButton = (label: string) => (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="default" disabled={offline} onClick={onNewCommand}>
        {translate(label as never)}
      </Button>
    </div>
  );
  return (
    <SettingsSection
      title={translate("machines.repair.title" as never, {
        name: machine.name,
      })}
      variant="stack"
      data-testid="machine-repair"
    >
      {expired
        ? (
          <div className="flex flex-col gap-4">
            <ArtifactNotice tone="warning">
              {translate(
                (steps
                  ? "machines.wizard.install.expired"
                  : "machines.add.expired") as never,
              )}
            </ArtifactNotice>
            {newButton(
              steps
                ? "machines.wizard.install.newSettings"
                : "machines.add.new",
            )}
          </div>
        )
        : (
          <div className="flex flex-col gap-4">
            {unproven
              ? (
                <UnprovenSystemNotice
                  os={machine.os}
                  architecture={machine.architecture}
                  translate={translate}
                />
              )
              : null}
            {steps
              ? (
                <SetupInstructions
                  input={input}
                  code={issued.enrollmentToken}
                  expiresAt={issued.expiresAt}
                  now={now}
                  serverUrl={globalThis.location?.origin ?? ""}
                  translate={translate}
                />
              )
              : (
                <>
                  <MachineCommand
                    command={issued.command}
                    expiresAt={issued.expiresAt}
                    now={now}
                    release={issued}
                    translate={translate}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="ghost" onClick={() => setByHand(true)}>
                      {translate("machines.repair.byHand" as never)}
                    </Button>
                  </div>
                </>
              )}
            <MachineStatusLine
              progress={{
                kind: "waiting",
                stillWaiting: now - issued.issuedAt >= STILL_WAITING_AFTER_MS,
              }}
              translate={translate}
            />
          </div>
        )}
    </SettingsSection>
  );
}

function MachineStatusLine(
  { progress, translate }: { progress: AddProgress; translate: Translator },
) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-line="status">
      {progress.kind === "waiting" || progress.kind === "checking"
        ? (
          <Loader2Icon
            aria-hidden="true"
            className="size-4 animate-spin text-muted-foreground"
          />
        )
        : null}
      <p
        className="text-sm text-muted-foreground"
        role="status"
        aria-live="polite"
        data-testid="machine-add-status"
      >
        {translate(
          `machines.add.line.${
            progress.kind === "waiting" && progress.stillWaiting
              ? "stillWaiting"
              : progress.kind
          }` as never,
        )}
      </p>
    </div>
  );
}
