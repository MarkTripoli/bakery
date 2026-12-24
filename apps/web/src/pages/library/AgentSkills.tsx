import { useRef, useState } from "react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { InlineLink } from "@/components/ui/inline-link";
import { EmptyState } from "@/components/ui/list-state";
import { HelpTip } from "../../components/help-tip.tsx";
import { ArtifactAlertDialog, ArtifactNotice } from "../ArtifactPublish.tsx";
import type {
  AgentDefinitionResponse,
  AgentVersionResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  skillQueryOptions,
  skillVersionQueryOptions,
} from "../../api/query.ts";
import { asyncKindForError, failureStatus } from "../../app/async-state.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import {
  AddSkillDialog,
  ChooseVersionDialog,
  SkillChangeNotes,
} from "./AgentSkillDialogs.tsx";
import { defaultVersion } from "./agent-state.ts";
import {
  bindingsOf,
  nextRevision,
  type SkillBindings,
  type SkillRow,
  skillRowOf,
  versionInputFor,
  withBinding,
  withoutBinding,
} from "./agent-skills-state.ts";
import { belongsToWords } from "./skills-state.ts";

type Dialog =
  | { readonly kind: "use"; readonly row: SkillRow }
  | { readonly kind: "choose"; readonly row: SkillRow }
  | { readonly kind: "remove"; readonly row: SkillRow }
  | { readonly kind: "add" }
  | null;

type Failure = "conflict" | "offline" | "failed" | null;

function failureOf(error: unknown): Exclude<Failure, null> {
  if (asyncKindForError(error) === "offline") return "offline";
  const status = failureStatus(error);
  return status === 409 || status === 412 ? "conflict" : "failed";
}

export function AgentSkills(
  { agent, agentName, versions, canManage, offline }: {
    readonly agent: AgentDefinitionResponse;
    readonly agentName: string;
    readonly versions: readonly AgentVersionResponse[];
    readonly canManage: boolean;
    readonly offline: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const disconnected = useOffline();
  const organizationId = scope.organizationId as string;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [failure, setFailure] = useState<Failure>(null);
  const [notInUse, setNotInUse] = useState<AgentVersionResponse | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const base = defaultVersion(versions, agent.activeVersionId);
  const bindings: SkillBindings = base === null ? {} : bindingsOf(base);
  const entries = Object.entries(bindings).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  const versionReads = useQueries({
    queries: entries.map(([, id]) => skillVersionQueryOptions(api, scope, id)),
  });
  const skillReads = useQueries({
    queries: versionReads.map((read) =>
      skillQueryOptions(api, scope, read.data?.skillId ?? "")
    ),
  });
  const rows = entries.map(([name, id], index) =>
    skillRowOf(name, id, {
      version: versionReads[index]?.data,
      skill: skillReads[index]?.data,
      failed: versionReads[index]?.isError === true ||
        skillReads[index]?.isError === true,
    })
  );

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["protected"] });
  const save = useMutation({
    mutationKey: ["agents.skills.save"],
    mutationFn: async (
      { from, next }: {
        readonly from: AgentVersionResponse;
        readonly next: SkillBindings;
      },
    ): Promise<AgentVersionResponse | null> => {
      const created = await api.createAgentVersion({
        organizationId,
        agentId: agent.id,
        input: await versionInputFor(from, nextRevision(versions), next),
        idempotencyKey: crypto.randomUUID(),
      });
      if (!created.ok) throw created.error;
      const activated = await api.activateAgentVersion({
        organizationId,
        id: agent.id,
        versionId: created.data.id,
        version: agent.version,
        idempotencyKey: crypto.randomUUID(),
      });
      return activated.ok ? null : created.data;
    },
    onSettled: refresh,
  });
  const useSaved = useMutation({
    mutationKey: ["agents.skills.useSaved"],
    mutationFn: async (versionId: string) => {
      const result = await api.activateAgentVersion({
        organizationId,
        id: agent.id,
        versionId,
        version: agent.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: refresh,
  });
  const pending = save.isPending || useSaved.isPending;

  const open = (next: Dialog, menuTrigger?: string) => {
    const trigger = menuTrigger === undefined ? null : document.querySelector<
      HTMLElement
    >(`[data-skill-binding="${CSS.escape(menuTrigger)}"] [aria-haspopup]`);
    opener.current = trigger ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    setFailure(null);
    setNotInUse(null);
    setDialog(next);
  };
  const close = () => {
    setDialog(null);
    focusAfterPaint(() => opener.current);
  };
  const apply = async (next: SkillBindings) => {
    if (base === null) return;
    setFailure(null);
    try {
      const saved = await save.mutateAsync({ from: base, next });
      setNotInUse(saved);
      close();
    } catch (error) {
      const kind = failureOf(error);
      setFailure(kind);
      if (kind === "conflict") close();
    }
  };
  const useTheSaved = async (version: AgentVersionResponse) => {
    setFailure(null);
    try {
      await useSaved.mutateAsync(version.id);
      setNotInUse(null);
    } catch (error) {
      setFailure(failureOf(error));
    }
  };

  if (base === null) return null;

  const failureNotice = failure === null
    ? null
    : (
      <ArtifactNotice tone={failure === "conflict" ? "warning" : "error"}>
        {failure === "conflict"
          ? translate("library.agent.skills.notice.conflict", {
            agent: agentName,
          })
          : translate(`library.workflow.${failure}`)}
      </ArtifactNotice>
    );
  const frame = {
    agentName,
    currentRevision: base.revision,
    nextRevision: nextRevision(versions),
    noneInUse: agent.activeVersionId === null,
    pending,
    notice: failureNotice,
    onClose: close,
  };
  const changeable = canManage && !offline && !pending;

  const nameCell = (row: SkillRow) => {
    const skill = row.skill;
    const belongs = skill === null ? null : belongsToWords(skill.scope);
    return (
      <div className="flex flex-col">
        <div className="flex flex-wrap items-center gap-2">
          {skill === null || row.kind === "hidden"
            ? <p className="text-sm">{row.bindingName}</p>
            : (
              <InlineLink
                href={`/library/skills/${skill.id}`}
                onClick={(event) => {
                  event.preventDefault();
                  void navigate({
                    to: "/library/skills/$skillId",
                    params: { skillId: skill.id },
                  });
                }}
              >
                {skill.name}
              </InlineLink>
            )}
          {row.kind === "off"
            ? (
              <Badge variant="destructive">
                {translate("library.skills.badge.turnedOff")}
              </Badge>
            )
            : null}
        </div>
        {belongs === null ? null : (
          <p className="text-xs text-foreground/70">
            {translate(belongs.key)}
          </p>
        )}
      </div>
    );
  };
  const versionLine = (row: SkillRow) =>
    row.kind === "behind" && row.givenOutRevision !== null
      ? translate("library.agent.skills.line.behind", {
        version: row.givenOutRevision,
      })
      : row.kind === "off"
      ? translate("library.agent.skills.line.off", { agent: agentName })
      : row.kind === "hidden"
      ? translate("library.agent.skills.line.hidden")
      : null;
  const versionCell = (row: SkillRow) => {
    const line = versionLine(row);
    return (
      <div className="flex flex-col">
        {row.kind === "hidden" || (disconnected && row.version === null)
          ? null
          : (
            <p className="text-sm">
              {row.version === null
                ? translate("library.agent.skills.table.loading")
                : translate("library.agent.skills.line.version", {
                  version: row.version.revision,
                })}
            </p>
          )}
        {line === null
          ? null
          : <p className="text-xs text-foreground/70">{line}</p>}
      </div>
    );
  };
  const mainButton = (row: SkillRow) => {
    if (!canManage || row.kind === "loading" || row.kind === "current") {
      return null;
    }
    return row.kind === "behind" && row.givenOutRevision !== null
      ? (
        <Button
          variant="outline"
          disabled={!changeable}
          onClick={() => open({ kind: "use", row })}
        >
          {translate("library.workflow.versions.useNamed", {
            version: row.givenOutRevision,
          })}
        </Button>
      )
      : (
        <Button
          variant="outline"
          disabled={!changeable}
          onClick={() => open({ kind: "remove", row })}
        >
          {translate("library.agent.skills.remove")}
        </Button>
      );
  };
  const moreMenu = (row: SkillRow) => {
    if (!canManage || row.kind === "loading") return null;
    const label = translate("library.agent.skills.table.more", {
      skill: row.skill?.name ?? row.bindingName,
    });
    const items = [
      ...(row.skill !== null && row.kind !== "hidden"
        ? [{
          id: "choose",
          label: translate("library.agent.skills.menu.choose"),
          disabled: !changeable,
        }]
        : []),
      {
        id: "remove",
        label: translate("library.agent.skills.menu.remove", {
          agent: agentName,
        }),
        disabled: !changeable,
      },
    ];
    return (
      <Popover
        open={menuFor === row.bindingName}
        onOpenChange={(next) => setMenuFor(next ? row.bindingName : null)}
      >
        <PopoverTrigger asChild>
          <Button
            aria-label={label}
            className="pointer-coarse:h-11"
            size="sm"
            type="button"
            variant="outline"
          >
            {translate("library.skill.actions.more")}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" aria-label={label} className="w-auto p-1">
          <nav aria-label={label} className="flex flex-col">
            {items.map((item) => (
              <Button
                className="justify-start pointer-coarse:h-11"
                disabled={item.disabled}
                key={item.id}
                onClick={() => {
                  setMenuFor(null);
                  open(
                    { kind: item.id === "choose" ? "choose" : "remove", row },
                    row.bindingName,
                  );
                }}
                type="button"
                variant="ghost"
              >
                {item.label}
              </Button>
            ))}
          </nav>
        </PopoverContent>
      </Popover>
    );
  };
  const actionCell = (row: SkillRow) => (
    <div className="flex flex-wrap items-center gap-2">
      {mainButton(row)}
      {moreMenu(row)}
    </div>
  );

  const body = rows.length === 0
    ? (
      <EmptyState
        body={translate("library.agent.skills.emptyBody")}
        title={translate("library.agent.skills.empty", { agent: agentName })}
      />
    )
    : phone
    ? (
      <div
        className="flex flex-col"
        role="list"
        aria-label={translate("library.agent.skills.table.caption", {
          agent: agentName,
        })}
      >
        {rows.map((row) => (
          <div
            key={row.bindingName}
            role="listitem"
            data-skill-binding={row.bindingName}
          >
            <article className="flex flex-col gap-2 border-b border-border py-3">
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 flex-1">{nameCell(row)}</span>
                {moreMenu(row)}
              </div>
              <div className="flex flex-col gap-4">
                {versionCell(row)}
                {row.kind === "behind" ? mainButton(row) : null}
              </div>
            </article>
          </div>
        ))}
      </div>
    )
    : (
      <DataTable
        caption={translate("library.agent.skills.table.caption", {
          agent: agentName,
        })}
        captionHidden
        columns={[
          {
            id: "skill",
            header: translate("library.agent.skills.table.skill"),
            cell: nameCell,
          },
          {
            id: "version",
            header: translate("library.agent.skills.table.version"),
            cell: versionCell,
          },
          {
            id: "actions",
            header: (
              <span className="sr-only">
                {translate("library.agent.skills.table.actions")}
              </span>
            ),
            align: "end",
            width: "240px",
            cell: actionCell,
          },
        ]}
        getRowAttributes={(row) => ({ "data-skill-binding": row.bindingName })}
        getRowKey={(row) => row.bindingName}
        rows={rows}
        variant="ruled"
      />
    );

  const useRow = dialog?.kind === "use" ? dialog.row : null;
  const removeRow = dialog?.kind === "remove" ? dialog.row : null;
  const skillNameOf = (row: SkillRow) => row.skill?.name ?? row.bindingName;

  return (
    <>
      <Card data-testid="agent-skills">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {translate("library.agent.skills")}
            <HelpTip label={translate("library.agent.skills")}>
              {translate("library.agent.skills.help")}
            </HelpTip>
          </CardTitle>
          {canManage
            ? (
              <CardAction>
                <Button
                  variant="outline"
                  disabled={!changeable}
                  onClick={() => open({ kind: "add" })}
                >
                  {translate("library.agent.skills.add")}
                </Button>
              </CardAction>
            )
            : null}
        </CardHeader>
        <CardContent className="gap-4">
          {notInUse === null ? null : (
            <ArtifactNotice
              tone="warning"
              action={
                <Button
                  variant="outline"
                  disabled={pending || offline}
                  onClick={() => void useTheSaved(notInUse)}
                >
                  {translate("library.agent.skills.notice.useThis")}
                </Button>
              }
            >
              {translate("library.agent.skills.notice.saved", {
                next: notInUse.revision,
              })}
            </ArtifactNotice>
          )}
          {dialog === null ? failureNotice : null}
          {disconnected && rows.some((row) => row.kind === "loading")
            ? <OfflineRead />
            : null}
          {body}
          {canManage ? null : (
            <p className="text-sm text-foreground/70">
              {translate("library.agent.skills.adminOnly")}
            </p>
          )}
        </CardContent>
      </Card>

      {useRow !== null && useRow.givenOutVersionId !== null &&
          useRow.givenOutRevision !== null
        ? (
          <ArtifactAlertDialog
            open
            onOpenChange={(next) => !next && !pending && close()}
            busy={pending}
            title={translate("library.agent.skills.dialog.use.title", {
              skill: skillNameOf(useRow),
              version: useRow.givenOutRevision,
              agent: agentName,
            })}
            cancelAction={
              <Button variant="outline" onClick={close}>
                {translate("core.actions.cancel")}
              </Button>
            }
            confirmAction={
              <Button
                disabled={pending}
                onClick={() =>
                  void apply(
                    withBinding(
                      bindings,
                      useRow.bindingName,
                      useRow.givenOutVersionId as string,
                    ),
                  )}
              >
                {translate("library.agent.skills.dialog.save")}
              </Button>
            }
          >
            <div className="flex flex-col gap-2">
              <p>
                {translate("library.agent.skills.dialog.use.body", {
                  agent: agentName,
                  next: frame.nextRevision,
                  current: base.revision,
                  skill: skillNameOf(useRow),
                  version: useRow.givenOutRevision,
                })}
              </p>
              <SkillChangeNotes {...frame} />
              {failureNotice}
            </div>
          </ArtifactAlertDialog>
        )
        : null}
      {removeRow === null ? null : (
        <ArtifactAlertDialog
          open
          onOpenChange={(next) => !next && !pending && close()}
          busy={pending}
          title={translate("library.agent.skills.dialog.remove.title", {
            skill: skillNameOf(removeRow),
            agent: agentName,
          })}
          cancelAction={
            <Button variant="outline" onClick={close}>
              {translate("core.actions.cancel")}
            </Button>
          }
          confirmAction={
            <Button
              disabled={pending}
              onClick={() =>
                void apply(withoutBinding(bindings, removeRow.bindingName))}
            >
              {translate("library.agent.skills.remove")}
            </Button>
          }
        >
          <div className="flex flex-col gap-2">
            <p>
              {translate("library.agent.skills.dialog.remove.body", {
                agent: agentName,
                next: frame.nextRevision,
                skill: skillNameOf(removeRow),
              })}
            </p>
            <SkillChangeNotes {...frame} />
            {failureNotice}
          </div>
        </ArtifactAlertDialog>
      )}
      {dialog?.kind === "choose"
        ? (
          <ChooseVersionDialog
            {...frame}
            bindings={bindings}
            onSave={(next) => void apply(next)}
            row={dialog.row}
          />
        )
        : null}
      {dialog?.kind === "add"
        ? (
          <AddSkillDialog
            {...frame}
            bindings={bindings}
            onSave={(next) => void apply(next)}
            rows={rows}
          />
        )
        : null}
    </>
  );
}
