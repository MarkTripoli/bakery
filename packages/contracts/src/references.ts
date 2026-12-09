export const REFERENCE_TYPES = Object.freeze(
  [
    "github.issue",
    "github.pull_request",
    "github.repository",
    "skill",
    "mcp.connection",
    "linear.issue",
  ] as const,
);

export type ReferenceType = typeof REFERENCE_TYPES[number];

export type GitHubReferenceType = Exclude<
  ReferenceType,
  "skill" | "mcp.connection" | "linear.issue"
>;

export const MAX_TASK_REFERENCES = 10;

export type ReferenceDeclaration = Readonly<{
  family:
    | "issue"
    | "pull_request"
    | "repository"
    | "skill"
    | "mcp_connection"
    | "linear_issue";
  provider: "github" | "bakery" | "linear";
  noun: string;
  trigger: "@" | "/";
}>;

export const REFERENCE_DECLARATIONS: Readonly<
  Record<ReferenceType, ReferenceDeclaration>
> = Object.freeze({
  "github.issue": {
    family: "issue",
    provider: "github",
    noun: "GitHub issue",
    trigger: "@",
  },
  "github.pull_request": {
    family: "pull_request",
    provider: "github",
    noun: "GitHub pull request",
    trigger: "@",
  },
  "github.repository": {
    family: "repository",
    provider: "github",
    noun: "GitHub repository",
    trigger: "@",
  },
  skill: {
    family: "skill",
    provider: "bakery",
    noun: "Skill",
    trigger: "/",
  },
  "mcp.connection": {
    family: "mcp_connection",
    provider: "bakery",
    noun: "MCP connection",
    trigger: "@",
  },
  "linear.issue": {
    family: "linear_issue",
    provider: "linear",
    noun: "Linear issue",
    trigger: "@",
  },
});

export type ReferenceTarget = Readonly<{ type: ReferenceType; key: string }>;

export type GitHubReferenceTarget = Readonly<
  { type: GitHubReferenceType; key: string }
>;

export type LinearReferenceTarget = Readonly<
  { type: "linear.issue"; key: string }
>;

export function isLinearReference(
  target: ReferenceTarget,
): target is LinearReferenceTarget {
  return target.type === "linear.issue";
}

export function isGitHubReference(
  target: ReferenceTarget,
): target is GitHubReferenceTarget {
  return target.type.startsWith("github.");
}

export type GitHubReferenceParts = Readonly<{
  fullName: string;
  number: number | null;
}>;

const OWNER = "[A-Za-z0-9][A-Za-z0-9-]{0,38}";
const REPOSITORY = "(?!\\.{1,2}(?:[#!]|$))[A-Za-z0-9._-]{1,100}";
const NUMBER = "[1-9][0-9]{0,8}";

const UUID =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const SKILL_KEY = new RegExp(`^(${UUID})@(${UUID})$`);
const MCP_KEY = new RegExp(`^${UUID}$`);
const LINEAR_KEY = /^([A-Z][A-Z0-9]{0,9})-([1-9][0-9]{0,8})$/;

const KEY_PATTERNS: Readonly<Record<GitHubReferenceType, RegExp>> = {
  "github.issue": new RegExp(`^(${OWNER}/${REPOSITORY})#(${NUMBER})$`),
  "github.pull_request": new RegExp(`^(${OWNER}/${REPOSITORY})!(${NUMBER})$`),
  "github.repository": new RegExp(`^(${OWNER}/${REPOSITORY})$`),
};

const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);

const GITHUB_PAGES = new Set([
  "about",
  "apps",
  "collections",
  "enterprises",
  "events",
  "explore",
  "features",
  "login",
  "marketplace",
  "new",
  "notifications",
  "orgs",
  "pricing",
  "search",
  "settings",
  "sponsors",
  "topics",
  "trending",
  "users",
]);

export function parseReferenceKey(
  target: ReferenceTarget,
): GitHubReferenceParts | null {
  if (!isGitHubReference(target)) return null;
  const found = KEY_PATTERNS[target.type].exec(target.key);
  if (found === null) return null;
  return {
    fullName: found[1],
    number: found[2] === undefined ? null : Number(found[2]),
  };
}

export function parseSkillReferenceKey(
  key: string,
): Readonly<{ skillId: string; versionId: string }> | null {
  const found = SKILL_KEY.exec(key);
  if (found === null) return null;
  return {
    skillId: found[1].toLowerCase(),
    versionId: found[2].toLowerCase(),
  };
}

export function parseMcpReferenceKey(
  key: string,
): Readonly<{ connectionId: string }> | null {
  return MCP_KEY.test(key) ? { connectionId: key.toLowerCase() } : null;
}

export function parseLinearReferenceKey(
  key: string,
): Readonly<{ teamKey: string; number: number }> | null {
  const found = LINEAR_KEY.exec(key);
  if (found === null) return null;
  return { teamKey: found[1], number: Number(found[2]) };
}

export function isReferenceKey(target: ReferenceTarget): boolean {
  if (isGitHubReference(target)) return parseReferenceKey(target) !== null;
  if (isLinearReference(target)) {
    return parseLinearReferenceKey(target.key) !== null;
  }
  return target.type === "skill"
    ? parseSkillReferenceKey(target.key) !== null
    : parseMcpReferenceKey(target.key) !== null;
}

export function referenceKey(
  type: GitHubReferenceType,
  fullName: string,
  number: number | null,
): string {
  if (type === "github.repository") return fullName;
  return `${fullName}${type === "github.issue" ? "#" : "!"}${number}`;
}

function matchLinearUrl(url: URL): LinearReferenceTarget | null {
  const [workspace, section, identifier] = url.pathname.split("/").filter(
    (segment) => segment !== "",
  );
  if (
    workspace === undefined || section !== "issue" || identifier === undefined
  ) return null;
  const key = identifier.toUpperCase();
  return parseLinearReferenceKey(key) === null
    ? null
    : { type: "linear.issue", key };
}

export function matchReferenceUrl(
  value: string,
): GitHubReferenceTarget | LinearReferenceTarget | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.hostname === "linear.app" && url.port === "" && url.username === "" &&
    url.password === ""
  ) return matchLinearUrl(url);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    !GITHUB_HOSTS.has(url.hostname) || url.port !== "" ||
    url.username !== "" || url.password !== ""
  ) return null;
  const [owner, name, section, number] = url.pathname.split("/").filter(
    (segment) => segment !== "",
  );
  if (
    owner === undefined || name === undefined ||
    GITHUB_PAGES.has(owner.toLowerCase())
  ) return null;
  const fullName = `${owner}/${name.replace(/\.git$/, "")}`;
  const type = section === undefined
    ? "github.repository"
    : section === "issues"
    ? "github.issue"
    : section === "pull"
    ? "github.pull_request"
    : null;
  if (type === null) return null;
  const target = {
    type,
    key: referenceKey(type, fullName, Number(number)),
  } as const;
  return parseReferenceKey(target) === null ? null : target;
}

export function referenceHref(target: ReferenceTarget): string | null {
  if (target.type === "mcp.connection" || target.type === "linear.issue") {
    return null;
  }
  if (!isGitHubReference(target)) {
    const skill = parseSkillReferenceKey(target.key);
    return skill && `/library/skills/${skill.skillId}`;
  }
  const parts = parseReferenceKey(target);
  if (parts === null) return null;
  const root = `https://github.com/${parts.fullName}`;
  if (target.type === "github.repository") return root;
  const section = target.type === "github.issue" ? "issues" : "pull";
  return `${root}/${section}/${parts.number}`;
}

export function referenceLabel(target: ReferenceTarget): string {
  if (target.type === "mcp.connection") return "MCP connection";
  if (target.type === "linear.issue") return `Issue ${target.key}`;
  if (!isGitHubReference(target)) return "Skill";
  const parts = parseReferenceKey(target);
  if (parts === null || parts.number === null) return target.key;
  return target.type === "github.issue"
    ? `Issue #${parts.number}`
    : `Pull request #${parts.number}`;
}
