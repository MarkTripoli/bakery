import { readFileSync } from "node:fs";

export type TrustedApp = {
  slug: string;
  appId: number;
  botUserId: number;
  reason: string;
};

export type Author = {
  login: string;
  type: string;
  id: number;
  permission: string;
};

const writeLevels = new Set(["admin", "maintain", "write"]);

export const parseTrustedApps = (text: string): TrustedApp[] => {
  const parsed: unknown = JSON.parse(text);
  const apps = (parsed as { apps?: unknown }).apps;
  if (!Array.isArray(apps)) {
    throw new Error("trusted apps: apps must be a list");
  }
  return apps.map((app: Record<string, unknown>) => {
    const { slug, appId, botUserId, reason } = app;
    if (
      typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(slug) ||
      !Number.isSafeInteger(appId) || !Number.isSafeInteger(botUserId) ||
      typeof reason !== "string" || reason.length === 0
    ) {
      throw new Error(`trusted apps: malformed entry ${JSON.stringify(app)}`);
    }
    return { slug, appId, botUserId, reason } as TrustedApp;
  });
};

export const trustedAppFor = (
  author: Author,
  apps: readonly TrustedApp[],
): TrustedApp | undefined =>
  author.type === "Bot"
    ? apps.find((app) =>
      app.botUserId === author.id && author.login === `${app.slug}[bot]`
    )
    : undefined;

export const decide = (
  author: Author,
  apps: readonly TrustedApp[],
): { allowed: boolean; why: string } => {
  if (writeLevels.has(author.permission)) {
    return {
      allowed: true,
      why: `${author.login} has ${author.permission} access`,
    };
  }
  const app = trustedAppFor(author, apps);
  if (app) {
    return {
      allowed: true,
      why: `${author.login} is trusted app ${app.slug} (id ${app.appId})`,
    };
  }
  return {
    allowed: false,
    why:
      `outside contributor (${author.login} has ${author.permission} access): a maintainer must take this PR over`,
  };
};

const runFromEnvironment = (): void => {
  const env = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`maintainer gate: ${name} is not set`);
    return value;
  };
  const id = Number(env("AUTHOR_ID"));
  if (!Number.isSafeInteger(id)) {
    throw new Error("maintainer gate: AUTHOR_ID is not an integer");
  }
  const result = decide(
    {
      login: env("AUTHOR"),
      type: env("AUTHOR_TYPE"),
      id,
      permission: env("LEVEL"),
    },
    parseTrustedApps(readFileSync(env("TRUSTED_APPS"), "utf8")),
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
};

if (import.meta.main) runFromEnvironment();
