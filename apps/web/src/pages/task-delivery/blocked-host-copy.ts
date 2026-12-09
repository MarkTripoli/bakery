import { isHostName } from "../projects/check-hosts-state.ts";
import type { BlockedHostCheck } from "./model.ts";

type Translate = (
  key: never,
  values?: Readonly<Record<string, string | number>>,
) => string;

export type BlockedHostCopy = Readonly<{
  title: string;
  body: string;
  allowedLine: string | null;
  alsoLine: string;
  askAdmin: string | null;
  stillBlocked: readonly string[];
  action: "allowHosts" | "tell";
}>;

const hostsText = (t: Translate, hosts: readonly string[]): string => {
  const [first = "", second = "", third = ""] = hosts;
  if (hosts.length <= 1) {
    return t("tasks.checks.blockedHost.hosts.one" as never, { first });
  }
  if (hosts.length === 2) {
    return t("tasks.checks.blockedHost.hosts.two" as never, { first, second });
  }
  if (hosts.length === 3) {
    return t("tasks.checks.blockedHost.hosts.three" as never, {
      first,
      second,
      third,
    });
  }
  return t("tasks.checks.blockedHost.hosts.many" as never, {
    first,
    others: hosts.length - 1,
  });
};

export function blockedHostCopy(
  t: Translate,
  blocked: readonly BlockedHostCheck[],
  state: Readonly<{
    mayAllow: boolean;
    archived: boolean;
    pending: boolean;
    allowed: ReadonlySet<string>;
  }>,
): BlockedHostCopy {
  const hosts = [
    ...new Set(
      blocked.flatMap((check) => check.hosts).filter(isHostName),
    ),
  ].sort();
  const allowedNow = hosts.filter((host) => state.allowed.has(host));
  const stillBlocked = hosts.filter((host) => !state.allowed.has(host));
  const unknown = hosts.length === 0;
  const title = blocked.length > 1
    ? t("tasks.checks.blockedHost.headline.many" as never, {
      count: blocked.length,
    })
    : unknown
    ? t("tasks.checks.blockedHost.unknown" as never, {
      check: blocked[0]?.name ?? "",
    })
    : t("tasks.checks.blockedHost.needed" as never, {
      check: blocked[0]?.name ?? "",
      hosts: hostsText(t, hosts),
    });
  const body = unknown
    ? t("tasks.checks.blockedHost.bodyUnknown" as never)
    : t("tasks.checks.blockedHost.body" as never, {
      hosts: hostsText(t, hosts),
      count: hosts.length,
    });
  const askAdmin = state.mayAllow || state.pending ||
      (!unknown && stillBlocked.length === 0)
    ? null
    : state.archived
    ? t("tasks.checks.blockedHost.archived" as never)
    : unknown
    ? t("tasks.checks.blockedHost.askAdminUnknown" as never)
    : t("tasks.checks.blockedHost.askAdmin" as never, {
      count: stillBlocked.length,
    });
  const allowedLine = allowedNow.length === 0 ? null : [
    t("tasks.checks.blockedHost.allowedNow" as never, {
      hosts: hostsText(t, allowedNow),
      count: allowedNow.length,
    }),
    stillBlocked.length === 0
      ? null
      : t("tasks.checks.blockedHost.also" as never, {
        hosts: hostsText(t, stillBlocked),
        count: stillBlocked.length,
      }),
  ].filter((part) => part !== null).join(" ");
  const alsoLine = unknown
    ? t("tasks.checks.blockedHost.alsoUnknown" as never)
    : allowedLine ?? t("tasks.checks.blockedHost.also" as never, {
      hosts: hostsText(t, stillBlocked),
      count: stillBlocked.length,
    });
  return {
    title,
    alsoLine,
    askAdmin,
    body: [body, askAdmin].filter((part) => part !== null).join(" "),
    allowedLine,
    stillBlocked,
    action: state.mayAllow && (unknown || stillBlocked.length > 0)
      ? "allowHosts"
      : "tell",
  };
}
