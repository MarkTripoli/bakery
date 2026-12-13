import type { MessageKey } from "@bakery/i18n";
import type {
  AgentDefaults,
  InstallationUpdateStatus,
  IntegrationConnection,
} from "../../api/client.ts";
import { machineBadge } from "../machine-state.ts";
import { repositoryAttention } from "../projects/project-state.ts";

export type SettingsSummary = Readonly<{
  id: MessageKey;
  values?: Readonly<Record<string, string | number>>;
  tone?: "ok" | "warn" | "off";
}>;

export function repositoriesSummary(
  page: Readonly<{
    items: Parameters<typeof repositoryAttention>[0];
    nextCursor: string | null;
  }>,
): SettingsSummary | null {
  if (page.nextCursor !== null) return null;
  const attention = repositoryAttention(page.items);
  if (attention === null) return null;
  if (attention.total === 0) {
    return { id: "settings.landing.repositories.none", tone: "off" };
  }
  return attention.waiting === 0
    ? { id: "settings.landing.repositories.ready", tone: "ok" }
    : {
      id: "settings.landing.repositories.attention",
      values: { count: attention.waiting, total: attention.total },
      tone: "warn",
    };
}

export function machinesSummary(
  machines: readonly Parameters<typeof machineBadge>[0][],
): SettingsSummary {
  const badges = machines.map(machineBadge).filter((badge) =>
    badge !== "retired"
  );
  if (badges.length === 0) {
    return { id: "settings.landing.machines.none", tone: "off" };
  }
  const online =
    badges.filter((badge) => badge !== "offline" && badge !== "notResponding")
      .length;
  return {
    id: "settings.landing.machines.online",
    values: { count: online, total: badges.length },
    tone: online === 0 ? "warn" : "ok",
  };
}

export function agentsSummary(defaults: AgentDefaults): SettingsSummary {
  const { writer } = defaults;
  if (writer === null) return { id: "settings.landing.agents.none" };
  const model = writer.model ?? null;
  return model === null
    ? { id: "settings.landing.agents.default", values: { name: writer.name } }
    : {
      id: "settings.landing.agents.defaultWithModel",
      values: { name: writer.name, model },
    };
}

export function connectionsSummary(
  connections: readonly Pick<IntegrationConnection, "status" | "health">[],
): SettingsSummary {
  const live = connections.filter((connection) =>
    connection.status === "enabled" || connection.status === "degraded"
  );
  const waiting =
    live.filter((connection) =>
      connection.status === "degraded" || connection.health === "auth_required"
    ).length;
  if (waiting > 0) {
    return {
      id: "settings.landing.connections.attention",
      values: { count: waiting },
      tone: "warn",
    };
  }
  return {
    id: "settings.landing.connections.connected",
    values: { count: live.length },
  };
}

export function peopleSummary(
  members: readonly Readonly<{ status: string }>[],
): SettingsSummary {
  return {
    id: "settings.landing.people.count",
    values: {
      count: members.filter((member) => member.status === "active").length,
    },
  };
}

export function serverSummary(
  status: Pick<InstallationUpdateStatus, "healthy" | "lastFailure">,
): SettingsSummary {
  if (!status.healthy) {
    return { id: "settings.landing.server.unhealthy", tone: "warn" };
  }
  return status.lastFailure === null
    ? { id: "settings.landing.server.healthy", tone: "ok" }
    : { id: "settings.landing.server.updateFailed", tone: "warn" };
}
