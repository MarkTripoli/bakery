import type { Translator } from "@bakery/i18n";
import { Button } from "@/components/ui/button";
import { CodeBlock, SetupKey } from "@/components/ui/code-block";
import {
  AGENT_WORKSPACE_SETTING,
  type EnrollmentInput,
  minutesLeft,
  saveSetupCodeCommand,
  startWorkerCommand,
  WORKER_BWRAP_PROFILE_PATH,
  WORKER_NODE_MAJOR,
  WORKER_NODE_PATH,
  workerEnvironment,
  WORKER_SANDBOX_NOTE_KEYS,
  workerSandboxCommand,
} from "./machine-wizard.ts";
import { useCopiedFlash } from "../app/use-copied-flash.ts";

function Numbered({ n, text }: { n: number; text: string }) {
  return <h3 className="m-0 text-base font-medium">{`${n}. ${text}`}</h3>;
}

function Copyable(
  { code, label, translate, secret = false }: {
    code: string;
    label: string;
    translate: Translator;
    secret?: boolean;
  },
) {
  const [copied, setCopied] = useCopiedFlash();
  return (
    <div className="flex flex-col gap-2">
      {secret ? <SetupKey>{code}</SetupKey> : (
        <CodeBlock
          code={code}
          language="dotenv"
          variant="command"
          aria-label={label}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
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

export function SetupInstructions(
  { input, code, expiresAt, now, serverUrl, translate }: {
    input: EnrollmentInput;
    code: string;
    expiresAt: string;
    now: number;
    serverUrl: string;
    translate: Translator;
  },
) {
  const startCommand = startWorkerCommand(input.os);
  const settings = workerEnvironment({ serverUrl, input });
  let n = 0;
  return (
    <>
      <p className="m-0">
        {translate("machines.wizard.install.intro" as never)}
      </p>
      <p className="m-0 text-muted-foreground">
        {translate("machines.wizard.install.expires" as never, {
          minutes: minutesLeft(expiresAt, now),
        })}
      </p>
      <Numbered
        n={++n}
        text={translate("machines.wizard.install.copyCode" as never)}
      />
      <Copyable
        secret
        code={code}
        label={translate("machines.wizard.install.copyCode" as never)}
        translate={translate}
      />
      <Numbered
        n={++n}
        text={translate("machines.wizard.install.saveCode" as never)}
      />
      <Copyable
        code={saveSetupCodeCommand()}
        label={translate("machines.wizard.install.saveCode" as never)}
        translate={translate}
      />
      <p className="m-0 text-muted-foreground">
        {translate("machines.wizard.install.saveCodeHint" as never)}
      </p>
      <Numbered
        n={++n}
        text={translate("machines.wizard.install.settings.linux" as never)}
      />
      <Copyable
        code={settings}
        label={translate("machines.wizard.install.settings.linux" as never)}
        translate={translate}
      />
      <p className="m-0 text-muted-foreground">
        {translate("machines.wizard.install.workspace" as never, {
          setting: AGENT_WORKSPACE_SETTING,
        })}
      </p>
      <Numbered
        n={++n}
        text={translate("machines.wizard.install.sandbox")}
      />
      <Copyable
        code={workerSandboxCommand()}
        label={translate("machines.wizard.install.sandbox")}
        translate={translate}
      />
      <ul className="m-0 list-disc pl-5 text-muted-foreground">
        {WORKER_SANDBOX_NOTE_KEYS.map((key) => (
          <li key={key}>
            {translate(key, { path: WORKER_BWRAP_PROFILE_PATH })}
          </li>
        ))}
      </ul>
      <p className="m-0 text-muted-foreground">
        {translate("machines.wizard.install.sandboxHint", {
          version: WORKER_NODE_MAJOR,
          path: WORKER_NODE_PATH,
        })}
      </p>
      <Numbered
        n={n + 1}
        text={translate("machines.wizard.install.start.linux" as never)}
      />
      {startCommand
        ? (
          <Copyable
            code={startCommand}
            label={translate("machines.wizard.install.start.linux" as never)}
            translate={translate}
          />
        )
        : null}
    </>
  );
}
