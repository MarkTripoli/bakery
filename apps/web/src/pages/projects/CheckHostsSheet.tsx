import { useEffect, useId, useState } from "react";
import * as UI from "@bakery/ui";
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

  return (
    <UI.Sheet
      open
      onOpenChange={(open) => !open && !writes.pending && onClose()}
      state={writes.pending ? "submitting" : "open"}
      title={translate("projects.repository.hosts.sheet" as never)}
      variant="side"
    >
      <UI.Stack gap="standard">
        <UI.Text variant="muted">
          {translate("projects.repository.hosts.intro" as never)}
        </UI.Text>
        {already.length === 0 ? null : (
          <UI.InlineNotice
            data-testid="check-hosts-already"
            id={alreadyId}
            role="status"
            tabIndex={-1}
            tone="information"
          >
            {translate("projects.repository.hosts.alreadyAllowed" as never, {
              hosts: already.join(", "),
              count: already.length,
            })}
          </UI.InlineNotice>
        )}
        {writes.failure === null ? null : (
          <UI.InlineNotice
            role="alert"
            tone={writes.failure === "conflict" ? "warning" : "error"}
          >
            {translate(
              `projects.repository.hosts.failure.${writes.failure}` as never,
            )}
            {writes.failure === "conflict"
              ? (
                <>
                  {" "}
                  <UI.Button variant="text" onClick={() => void reload()}>
                    {translate("projects.repository.hosts.reload" as never)}
                  </UI.Button>
                </>
              )
              : null}
          </UI.InlineNotice>
        )}
        {writes.refusal === null
          ? null
          : (
            <UI.InlineNotice role="alert" tone="error">
              {translate(
                `projects.repository.hosts.problem.${writes.refusal.problem}` as never,
                { host: refusedHost },
              )}
            </UI.InlineNotice>
          )}
        {draft.rows.length === 0
          ? (
            <UI.Text variant="muted">
              {translate("projects.repository.hosts.noneLeft" as never)}
            </UI.Text>
          )
          : (
            <UI.Stack
              gap="compact"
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
                    <UI.Tooltip
                      content={translate(
                        "projects.repository.hosts.row.removeShort" as never,
                      )}
                    >
                      <UI.IconButton
                        disabled={disabled}
                        label={translate(
                          "projects.repository.hosts.row.remove" as never,
                          { host: row.host },
                        )}
                        onClick={() => edit(removeHost(draft, row.host))}
                      >
                        <UI.IconGlyph name="close" size="small" />
                      </UI.IconButton>
                    </UI.Tooltip>
                  }
                />
              ))}
            </UI.Stack>
          )}
        {draft.removedDefaults.length === 0
          ? null
          : (
            <UI.Stack gap="compact" data-testid="check-hosts-removed-defaults">
              <UI.Text variant="strong">
                {translate(
                  "projects.repository.hosts.removedDefaults" as never,
                )}
              </UI.Text>
              {draft.removedDefaults.map((host) => (
                <UI.StackedRow
                  key={host}
                  flush
                  data-testid={`check-host-removed-${host}`}
                  title={
                    <UI.DataText variant="code" state="wrapped">
                      {host}
                    </UI.DataText>
                  }
                  titleLines="wrap"
                  status={
                    <UI.Button
                      variant="text"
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
                    </UI.Button>
                  }
                />
              ))}
            </UI.Stack>
          )}
        <UI.Field
          label={translate("projects.repository.hosts.add.label" as never)}
          htmlFor={inputId}
          error={addError}
          hint={kept
            ? translate("projects.repository.hosts.add.keptHost" as never)
            : undefined}
        >
          <UI.Inline gap="compact">
            <UI.TextInput
              type="text"
              id={inputId}
              name="host"
              autoComplete="off"
              inputMode="url"
              disabled={disabled}
              invalid={problem !== null}
              placeholder={translate(
                "projects.repository.hosts.add.placeholder" as never,
              )}
              value={text}
              onChange={(value) => {
                setText(value);
                setProblem(null);
                setKept(false);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                add();
              }}
            />
            <UI.Button variant="secondary" disabled={disabled} onClick={add}>
              {translate("projects.repository.hosts.add.action" as never)}
            </UI.Button>
          </UI.Inline>
        </UI.Field>
        <UI.Text variant="muted">
          {translate("projects.repository.hosts.note" as never)}
        </UI.Text>
        <UI.Inline gap="compact">
          <UI.Button
            id={saveId}
            variant="primary"
            disabled={disabled || !changed}
            loading={writes.pending}
            onClick={() => void save()}
          >
            {translate(
              (writes.pending
                ? "projects.repository.hosts.saving"
                : "projects.repository.hosts.save") as never,
            )}
          </UI.Button>
          <UI.Button variant="secondary" disabled={disabled} onClick={onClose}>
            {translate("projects.repository.hosts.cancel" as never)}
          </UI.Button>
        </UI.Inline>
      </UI.Stack>
    </UI.Sheet>
  );
}
