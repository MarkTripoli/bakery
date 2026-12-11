import { useId } from "react";
import * as UI from "@bakery/ui";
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
  sameDraft,
  savedDraft,
  unusableWarning,
} from "../pages/default-agents/model.ts";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";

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
    <UI.SettingsContent data-testid="default-agents">
      <UI.PageHeader
        description={translate("settings.defaultAgents.intro")}
        flush
        title={translate("settings.defaultAgents.title")}
        variant="list"
      />
      <UI.Panel>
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
      </UI.Panel>
    </UI.SettingsContent>
  );
}

function NoAccess() {
  const { translate } = useI18n();
  return (
    <UI.EmptyState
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
  const readOnlyNote = canEdit ? null : (
    <UI.Text variant="muted">
      {translate("settings.defaultAgents.readOnly")}
    </UI.Text>
  );
  if (nothingToChoose(agents, defaults)) {
    return (
      <UI.Stack gap="standard">
        <UI.InlineNotice
          action={
            <RouterLink to="/machines">
              {translate("settings.defaultAgents.openMachines")}
            </RouterLink>
          }
          tone="information"
        >
          {translate("settings.defaultAgents.none")}
        </UI.InlineNotice>
        {readOnlyNote}
      </UI.Stack>
    );
  }
  if (!canEdit) {
    return (
      <UI.Stack gap="standard">
        <UI.DescriptionList data-testid="default-agents-readonly">
          {DEFAULT_AGENT_ROLES.map((role) => {
            const chosen = defaults[role];
            return (
              <UI.DescriptionItem
                description={
                  <>
                    {chosen?.name ??
                      translate("settings.defaultAgents.notChosen")}
                    <AgentWarning agent={chosen} role={role} />
                  </>
                }
                icon={<UI.IconGlyph name="document" size="large" />}
                key={role}
                title={translate(ROLE_COPY[role].label)}
              />
            );
          })}
        </UI.DescriptionList>
        {readOnlyNote}
      </UI.Stack>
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
      <UI.Stack gap="standard">
        {notice === null ? null : (
          <UI.InlineNotice tone={notice.tone}>
            {translate(notice.message)}
          </UI.InlineNotice>
        )}
        {DEFAULT_AGENT_ROLES.map((role) => (
          <AgentField {...props} key={role} role={role} />
        ))}
        <UI.Inline gap="compact" variant="end">
          <UI.Button
            disabled={pending}
            onClick={props.onCancel}
            type="button"
            variant="quiet"
          >
            {translate("core.actions.cancel")}
          </UI.Button>
          <UI.Button
            disabled={isDisconnected(props.async) ||
              sameDraft(props.draft, savedDraft(defaults))}
            loading={pending}
            type="submit"
            variant="primary"
          >
            {translate("settings.defaultAgents.save")}
          </UI.Button>
        </UI.Inline>
      </UI.Stack>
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
  const warned = chosen !== null && chosen.state !== "ready";
  return (
    <UI.Stack gap="compact">
      <UI.Combobox
        aria-describedby={warned ? `${helpId} ${warningId}` : helpId}
        disabled={pending}
        id={`default-agents-${role}`}
        label={translate(ROLE_COPY[role].label)}
        name={role}
        onChange={(event) => onChange(role, event.currentTarget.value)}
        options={[
          { label: translate("settings.defaultAgents.notChosen"), value: "" },
          ...agents.map((agent) => ({
            disabled: agent.state !== "ready",
            label: agentOptionLabel(agent, translate),
            value: agent.agentId,
          })),
        ]}
        value={draft[role]}
      />
      <UI.Text id={helpId} variant="hint">
        {translate(ROLE_COPY[role].help)}
        {role === "answering" && draft.answering === "" &&
            defaults.answerer !== null
          ? ` ${
            translate("settings.defaultAgents.answering.until", {
              agent: defaults.answerer.name,
            })
          }`
          : ""}
      </UI.Text>
      <AgentWarning agent={chosen} id={warningId} role={role} />
    </UI.Stack>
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
  if (agent === null || agent.state === "ready") return null;
  return (
    <UI.InlineNotice id={id} tone="warning">
      {translate(unusableWarning(role, agent.state), { agent: agent.name })}
    </UI.InlineNotice>
  );
}
