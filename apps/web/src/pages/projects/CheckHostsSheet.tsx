import { useEffect, useId, useState } from "react";
import { Loader2Icon, XIcon } from "lucide-react";
import { fieldDescription, FormField } from "@/components/form-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { StackedRow } from "@/components/ui/data-table";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type {
  RepositoryCheckHostsResponse,
  RepositoryResponse,
} from "../../api/client.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { CheckHostRow } from "./CheckHostRow.tsx";
import {
  addHost,
  alreadyAllowed,
  draftOf,
  type HostProblem,
  hostProblem,
  type HostsDraft,
  hostsToSave,
  isChanged,
  readHostInput,
  removeHost,
} from "./check-hosts-state.ts";
import { useRepositoryCheckHosts } from "./use-repository-check-hosts.ts";

function startingDraft(
  saved: RepositoryCheckHostsResponse,
  hosts: readonly string[],
): HostsDraft {
  return hosts.reduce((draft, host) => {
    const input = readHostInput(host);
    return hostProblem(draft, input) === null && input.kind === "host"
      ? addHost(draft, input.host)
      : draft;
  }, draftOf(saved));
}

export function CheckHostsSheet(
  { repository, saved, initialHosts, onReload, onClose }: Readonly<{
    repository: RepositoryResponse;
    saved: RepositoryCheckHostsResponse;
    initialHosts: readonly string[];
    onReload: () => Promise<RepositoryCheckHostsResponse | undefined>;
    onClose: () => void;
  }>,
) {
  const { translate } = useI18n();
  const id = useId();
  const writes = useRepositoryCheckHosts(repository.id);
  const [current, setCurrent] = useState(saved);
  const [draft, setDraft] = useState(() => startingDraft(saved, initialHosts));
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<
    Readonly<{ kind: HostProblem; host: string }> | null
  >(null);
  const [kept, setKept] = useState(false);
  const [already] = useState(() => alreadyAllowed(saved, initialHosts));
  const saveId = `${id}-save`;
  const alreadyId = `${id}-already`;
  const inputId = `${id}-host`;

  useEffect(() => {
    if (initialHosts.length === 0) return;
    const target = isChanged(draft, current) ? saveId : alreadyId;
    focusAfterPaint(() => globalThis.document.getElementById(target));
  }, []);

  const changed = isChanged(draft, current);
  const disabled = writes.pending;
  const edit = (next: HostsDraft) => {
    writes.clearFailure();
    setDraft(next);
  };

  const add = () => {
    const input = readHostInput(text);
    const found = hostProblem(draft, input);
    if (found !== null || input.kind !== "host") {
      setProblem({
        kind: found ?? "invalid",
        host: input.kind === "host" ? input.host : text.trim(),
      });
      setKept(false);
      return;
    }
    edit(addHost(draft, input.host));
    setText("");
    setProblem(null);
    setKept(input.keptOnlyHost);
    focusAfterPaint(() => globalThis.document.getElementById(inputId));
  };

  const save = async () => {
    if (disabled || !changed) return;
    if (await writes.save(hostsToSave(draft), current.version)) onClose();
  };

  const reload = async () => {
    const fresh = await onReload();
    if (fresh === undefined) return;
    setCurrent(fresh);
    setDraft(draftOf(fresh));
    writes.clearFailure();
  };

  const refusedHost = writes.refusal?.host ?? text.trim();
  const addError = problem === null ? undefined : translate(
    `projects.repository.hosts.problem.${problem.kind}` as never,
    { host: problem.host },
  );

  const addHint = kept
    ? translate("projects.repository.hosts.add.keptHost" as never)
    : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !writes.pending && onClose()}
    >
      <DialogContent
        aria-busy={writes.pending || undefined}
        aria-describedby={undefined}
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            {translate("projects.repository.hosts.sheet" as never)}
          </DialogTitle>
        </DialogHeader>
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
          <p className="text-sm text-muted-foreground">
            {translate("projects.repository.hosts.intro" as never)}
          </p>
          {already.length === 0 ? null : (
            <Alert
              data-testid="check-hosts-already"
              id={alreadyId}
              role="status"
              tabIndex={-1}
            >
              <AlertDescription>
                {translate(
                  "projects.repository.hosts.alreadyAllowed" as never,
                  {
                    hosts: already.join(", "),
                    count: already.length,
                  },
                )}
              </AlertDescription>
            </Alert>
          )}
          {writes.failure === null ? null : (
            <ArtifactNotice
              tone={writes.failure === "conflict" ? "warning" : "error"}
              action={writes.failure === "conflict"
                ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => void reload()}
                  >
                    {translate("projects.repository.hosts.reload" as never)}
                  </Button>
                )
                : undefined}
            >
              <span
                role={writes.failure === "conflict" ? "alert" : undefined}
              >
                {translate(
                  `projects.repository.hosts.failure.${writes.failure}` as never,
                )}
              </span>
            </ArtifactNotice>
          )}
          {writes.refusal === null ? null : (
            <ArtifactNotice tone="error">
              {translate(
                `projects.repository.hosts.problem.${writes.refusal.problem}` as never,
                { host: refusedHost },
              )}
            </ArtifactNotice>
          )}
          {draft.rows.length === 0
            ? (
              <p className="text-sm text-muted-foreground">
                {translate("projects.repository.hosts.noneLeft" as never)}
              </p>
            )
            : (
              <TooltipProvider>
                <div
                  className="flex flex-col gap-2"
                  role="list"
                  aria-label={translate(
                    "projects.repository.hosts.listLabel" as never,
                  )}
                >
                  {draft.rows.map((row) => (
                    <CheckHostRow
                      key={row.host}
                      row={row}
                      trailing={
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="max-sm:size-11"
                              disabled={disabled}
                              aria-label={translate(
                                "projects.repository.hosts.row.remove" as never,
                                { host: row.host },
                              )}
                              onClick={() => edit(removeHost(draft, row.host))}
                            >
                              <XIcon aria-hidden="true" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>
                            {translate(
                              "projects.repository.hosts.row.removeShort" as never,
                            )}
                          </TooltipContent>
                        </Tooltip>
                      }
                    />
                  ))}
                </div>
              </TooltipProvider>
            )}
          {draft.removedDefaults.length === 0 ? null : (
            <div
              className="flex flex-col gap-2"
              data-testid="check-hosts-removed-defaults"
            >
              <p className="text-sm font-medium">
                {translate(
                  "projects.repository.hosts.removedDefaults" as never,
                )}
              </p>
              {draft.removedDefaults.map((host) => (
                <StackedRow
                  key={host}
                  flush
                  data-testid={`check-host-removed-${host}`}
                  title={
                    <span className="font-mono text-sm break-all">{host}</span>
                  }
                  titleLines="wrap"
                  status={
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={disabled}
                      aria-label={translate(
                        "projects.repository.hosts.row.addBackNamed" as never,
                        { host },
                      )}
                      onClick={() => edit(addHost(draft, host))}
                    >
                      {translate(
                        "projects.repository.hosts.row.addBack" as never,
                      )}
                    </Button>
                  }
                />
              ))}
            </div>
          )}
          <FormField
            label={translate("projects.repository.hosts.add.label" as never)}
            htmlFor={inputId}
            error={addError}
            hint={addHint}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="text"
                id={inputId}
                name="host"
                className="min-w-0 flex-1"
                autoComplete="off"
                inputMode="url"
                disabled={disabled}
                aria-describedby={fieldDescription(inputId, addError, addHint)}
                aria-invalid={problem !== null || undefined}
                placeholder={translate(
                  "projects.repository.hosts.add.placeholder" as never,
                )}
                value={text}
                onChange={(event) => {
                  setText(event.currentTarget.value);
                  setProblem(null);
                  setKept(false);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  add();
                }}
              />
              <Button
                type="button"
                variant="outline"
                disabled={disabled}
                onClick={add}
              >
                {translate("projects.repository.hosts.add.action" as never)}
              </Button>
            </div>
          </FormField>
          <p className="text-sm text-muted-foreground">
            {translate("projects.repository.hosts.note" as never)}
          </p>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={onClose}
          >
            {translate("projects.repository.hosts.cancel")}
          </Button>
          <Button
            type="button"
            id={saveId}
            disabled={disabled || !changed}
            aria-busy={writes.pending || undefined}
            onClick={() => void save()}
          >
            {writes.pending
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate(
              writes.pending
                ? "projects.repository.hosts.saving"
                : "projects.repository.hosts.save",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
