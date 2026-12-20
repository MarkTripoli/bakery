import { useId } from "react";
import { FileTextIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import type { AgentDefaultChoice, AgentDefaults } from "../api/client.ts";
import {
  ORGANIZATIONS_PATH,
  PERSONAL_SETTINGS_PATH,
} from "../app/auth-paths.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  DEFAULT_AGENT_ROLES,
  type DefaultAgentDraft,
  agentOptionLabel,
  type DefaultAgentRole,
  nothingToChoose,
  warningKey,
  sameDraft,
  savedDraft,
} from "../pages/default-agents/model.ts";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";

const ROLE_COPY = {
  writer: {
    label: "settings.defaultAgents.writer.label",
    help: "settings.defaultAgents.writer.help",
  },
  reviewer: {
    label: "settings.defaultAgents.reviewer.label",
    help: "settings.defaultAgents.reviewer.help",
  },
  answering: {
    label: "settings.defaultAgents.answering.label",
    help: "settings.defaultAgents.answering.help",
  },
} as const;

export type DefaultAgentsOutcome =
  | "idle"
  | "saved"
  | "changed"
  | "forbidden"
  | "failed";

const OUTCOME_NOTICE = {
  saved: { tone: "success", message: "settings.defaultAgents.saved" },
  changed: { tone: "warning", message: "settings.defaultAgents.changed" },
  forbidden: { tone: "error", message: "settings.defaultAgents.readOnly" },
  failed: { tone: "error", message: "settings.defaultAgents.saveError" },
} as const;

export type DefaultAgentsScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly defaults: AgentDefaults | undefined;
  readonly agents: readonly AgentDefaultChoice[];
  readonly draft: DefaultAgentDraft;
  readonly canEdit: boolean;
  readonly outcome: DefaultAgentsOutcome;
  readonly pending: boolean;
  readonly onChange: (role: DefaultAgentRole, agentId: string) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly onRetry: () => void;
};

export function DefaultAgentsScreen(props: DefaultAgentsScreenProps) {
  const { translate } = useI18n();
  const { async, defaults, onRetry } = props;
  return (
    <PageFrame data-testid="default-agents">
      <PageTitle
        subtitle={translate("settings.defaultAgents.intro")}
        title={translate("settings.defaultAgents.title")}
      />
      <Panel>
        {async === "forbidden" ? <NoAccess /> : (
          <SecurityAsyncBoundary
            card
            emptyAction={
              <RouterLink to={ORGANIZATIONS_PATH}>
                {translate("core.actions.switchOrganization")}
              </RouterLink>
            }
            emptyDescription={translate(
              "organizationSettings.empty.description",
            )}
            emptyTitle={translate("organizationSettings.empty.title")}
            kind={async}
            onRefresh={onRetry}
            onReload={onRetry}
            onRetry={onRetry}
          >
            {defaults === undefined
              ? null
              : <DefaultAgentsBody {...props} defaults={defaults} />}
          </SecurityAsyncBoundary>
        )}
      </Panel>
    </PageFrame>
  );
}

function NoAccess() {
  const { translate } = useI18n();
  return (
    <SettingsEmpty
      action={
        <RouterLink to={PERSONAL_SETTINGS_PATH}>
          {translate("settings.async.forbiddenAction")}
        </RouterLink>
      }
      data-testid="default-agents-forbidden"
      description={translate("settings.defaultAgents.forbidden.description")}
      title={translate("settings.defaultAgents.forbidden.title")}
    />
  );
}

function DefaultAgentsBody(
  props: DefaultAgentsScreenProps & { readonly defaults: AgentDefaults },
) {
  const { translate } = useI18n();
  const { agents, canEdit, defaults, outcome, pending } = props;
  const readOnlyNote = canEdit
    ? null
    : (
      <p className="m-0 text-sm text-muted-foreground">
        {translate("settings.defaultAgents.readOnly")}
      </p>
    );
  if (nothingToChoose(agents, defaults)) {
    return (
      <div className="flex flex-col gap-4">
        <Notice
          action={
            <RouterLink to="/machines">
              {translate("settings.defaultAgents.openMachines")}
            </RouterLink>
          }
          tone="information"
        >
          {translate("settings.defaultAgents.none")}
        </Notice>
        {readOnlyNote}
      </div>
    );
  }
  if (!canEdit) {
    return (
      <div className="flex flex-col gap-4">
        <DescriptionList data-testid="default-agents-readonly">
          {DEFAULT_AGENT_ROLES.map((role) => {
            const chosen = defaults[role];
            return (
              <DescriptionItem
                description={
                  <>
                    {chosen?.name ??
                      translate("settings.defaultAgents.notChosen")}
                    <AgentWarning agent={chosen} role={role} />
                  </>
                }
                icon={<FileTextIcon aria-hidden="true" className="size-5" />}
                key={role}
                title={translate(ROLE_COPY[role].label)}
              />
            );
          })}
        </DescriptionList>
        {readOnlyNote}
      </div>
    );
  }
  const notice = outcome === "idle" ? null : OUTCOME_NOTICE[outcome];
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave();
      }}
    >
      <div className="flex flex-col gap-4">
        {notice === null
          ? null
          : <Notice tone={notice.tone}>{translate(notice.message)}</Notice>}
        {DEFAULT_AGENT_ROLES.map((role) => (
          <AgentField {...props} key={role} role={role} />
        ))}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            disabled={pending}
            onClick={props.onCancel}
            type="button"
            variant="ghost"
          >
            {translate("core.actions.cancel")}
          </Button>
          <BusyButton
            disabled={isDisconnected(props.async) ||
              sameDraft(props.draft, savedDraft(defaults))}
            busy={pending}
            type="submit"
          >
            {translate("settings.defaultAgents.save")}
          </BusyButton>
        </div>
      </div>
    </form>
  );
}

function AgentField(
  { agents, defaults, draft, onChange, pending, role }:
    & DefaultAgentsScreenProps
    & {
      readonly defaults: AgentDefaults;
      readonly role: DefaultAgentRole;
    },
) {
  const { translate } = useI18n();
  const id = useId();
  const helpId = `${id}-help`;
  const warningId = `${id}-warning`;
  const chosen = agents.find((agent) => agent.agentId === draft[role]) ?? null;
  const offered = role === "answering"
    ? agents.filter((agent) =>
      agent.answersChat || agent.agentId === draft[role]
    )
    : agents;
  const warned = chosen !== null && warningKey(role, chosen) !== null;
  return (
    <div className="flex flex-col gap-2">
      <Combobox
        aria-describedby={warned ? `${helpId} ${warningId}` : helpId}
        disabled={pending}
        id={`default-agents-${role}`}
        label={translate(ROLE_COPY[role].label)}
        name={role}
        onChange={(event) => onChange(role, event.currentTarget.value)}
        options={[
          { label: translate("settings.defaultAgents.notChosen"), value: "" },
          ...offered.map((agent) => ({
            disabled: warningKey(role, agent) !== null,
            label: agentOptionLabel(agent, translate),
            value: agent.agentId,
          })),
        ]}
        value={draft[role]}
      />
      <p className="m-0 text-xs text-muted-foreground" id={helpId}>
        {translate(ROLE_COPY[role].help)}
        {role === "answering" && draft.answering === "" &&
            defaults.answerer !== null
          ? ` ${
            translate("settings.defaultAgents.answering.until", {
              agent: defaults.answerer.name,
            })
          }`
          : ""}
      </p>
      <AgentWarning agent={chosen} id={warningId} role={role} />
    </div>
  );
}

function AgentWarning(
  { agent, id, role }: {
    readonly agent: AgentDefaultChoice | null;
    readonly id?: string;
    readonly role: DefaultAgentRole;
  },
) {
  const { translate } = useI18n();
  const key = agent === null ? null : warningKey(role, agent);
  if (agent === null || key === null) return null;
  return (
    <Notice id={id} tone="warning">
      {translate(key, { agent: agent.name })}
    </Notice>
  );
}
