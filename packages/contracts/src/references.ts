export const REFERENCE_TYPES = Object.freeze(
  ["github.issue", "github.pull_request", "github.repository"] as const,
);

export type ReferenceType = typeof REFERENCE_TYPES[number];

export const MAX_TASK_REFERENCES = 10;

export type ReferenceDeclaration = Readonly<{
  family: "issue" | "pull_request" | "repository";
  provider: "github";
  noun: string;
  trigger: "@";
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
});

export type ReferenceTarget = Readonly<{ type: ReferenceType; key: string }>;

export type GitHubReferenceParts = Readonly<{
  fullName: string;
  number: number | null;
}>;

const OWNER = "[A-Za-z0-9][A-Za-z0-9-]{0,38}";
const REPOSITORY = "(?!\\.{1,2}(?:[#!]|$))[A-Za-z0-9._-]{1,100}";
const NUMBER = "[1-9][0-9]{0,8}";

const KEY_PATTERNS: Readonly<Record<ReferenceType, RegExp>> = {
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
  const found = KEY_PATTERNS[target.type].exec(target.key);
  if (found === null) return null;
  return {
    fullName: found[1],
    number: found[2] === undefined ? null : Number(found[2]),
  };
}

export function referenceKey(
  type: ReferenceType,
  fullName: string,
  number: number | null,
): string {
  if (type === "github.repository") return fullName;
  return `${fullName}${type === "github.issue" ? "#" : "!"}${number}`;
}

export function matchReferenceUrl(value: string): ReferenceTarget | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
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
  const parts = parseReferenceKey(target);
  if (parts === null) return null;
  const root = `https://github.com/${parts.fullName}`;
  if (target.type === "github.repository") return root;
  const section = target.type === "github.issue" ? "issues" : "pull";
  return `${root}/${section}/${parts.number}`;
}

export function referenceLabel(target: ReferenceTarget): string {
  const parts = parseReferenceKey(target);
  if (parts === null || parts.number === null) return target.key;
  return target.type === "github.issue"
    ? `Issue #${parts.number}`
    : `Pull request #${parts.number}`;
}
