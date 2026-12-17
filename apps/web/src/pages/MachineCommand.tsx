import type { Translator } from "@bakery/i18n";
import { CodeBlock } from "@/components/ui/code-block";
import { Button } from "@/components/ui/button";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { clockText } from "./machine-add.ts";
import { supportedRows } from "./machine-systems.ts";
import { useCopiedFlash } from "../app/use-copied-flash.ts";

function systemsText(translate: Translator): string {
  return supportedRows().map((row) =>
    `${translate(`machines.os.${row.os}` as never)} ${row.processor}`
  ).join(` ${translate("machines.add.or" as never)} `);
}

function CommandBox(
  { command, translate }: { command: string; translate: Translator },
) {
  const [copied, setCopied] = useCopiedFlash();
  return (
    <div className="flex flex-col gap-2">
      <CodeBlock
        code={command}
        language="bash"
        variant="command"
        state="overflowing"
        role="region"
        aria-label={translate("machines.add.commandLabel" as never)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => {
            void (async () => {
              try {
                await navigator.clipboard.writeText(command);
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

export type CommandRelease = Readonly<{
  workerReleaseState?: "published" | "none" | "unchecked";
  workerRelease?: string | null;
}>;

export function MachineCommand(
  { command, expiresAt, now, release, translate }: {
    command: string;
    expiresAt: string;
    now: number;
    release: CommandRelease;
    translate: Translator;
  },
) {
  return (
    <>
      {release.workerReleaseState === "none"
        ? (
          <ArtifactNotice tone="warning">
            {translate("machines.add.release.none" as never)}
          </ArtifactNotice>
        )
        : null}
      <CommandBox command={command} translate={translate} />
      <p className="text-sm text-foreground/70">
        {translate("machines.add.terminal" as never)}
      </p>
      <p className="text-sm text-foreground/70">
        {translate("machines.add.once" as never, {
          clock: clockText(expiresAt, now),
          systems: systemsText(translate),
        })}
      </p>
      {release.workerRelease
        ? (
          <p className="text-sm text-foreground/70">
            {translate("machines.add.release.published" as never, {
              version: release.workerRelease,
            })}
          </p>
        )
        : null}
    </>
  );
}
