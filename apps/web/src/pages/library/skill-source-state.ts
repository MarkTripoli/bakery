export const UNNAMED_IMPORT = "imported-skill";

export type SourceForm = {
  readonly address: string;
  readonly name: string;
  readonly licence: string;
  readonly sourceId: string;
  readonly revision: string;
  readonly folder: string;
  readonly label: string;
};

export const EMPTY_SOURCE_FORM: SourceForm = {
  address: "",
  name: "",
  licence: "",
  sourceId: "",
  revision: "",
  folder: "",
  label: "",
};

export type SourceProblem =
  | "address"
  | "notHttps"
  | "name"
  | "nameLong"
  | "nameCharacter"
  | "licence"
  | "licenceLong"
  | "folder"
  | "choose"
  | "revision";

export const SOURCE_TEXT_LIMIT = 200;

export function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || (code >= 0x7f && code < 0xa0);
  });
}

export function folderAllowed(folder: string): boolean {
  if (hasControlCharacter(folder)) return false;
  return cleanFolder(folder).split("/").every((part) =>
    part !== "." && part !== ".."
  );
}

export type SourceProblems = Partial<Record<keyof SourceForm, SourceProblem>>;

const ADDRESS_LIMIT = 60;
const ADDRESS_HEAD = 40;
const ADDRESS_TAIL = 16;

export function shortAddress(address: string): string {
  const characters = [...address];
  return characters.length <= ADDRESS_LIMIT
    ? address
    : `${characters.slice(0, ADDRESS_HEAD).join("")}…${
      characters.slice(-ADDRESS_TAIL).join("")
    }`;
}

export function httpsAddress(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    const plain = url.protocol === "https:" && url.port === "" &&
      url.username === "" && url.password === "" && url.search === "" &&
      url.hash === "";
    return plain ? url : null;
  } catch {
    return null;
  }
}

export function sourceProblems(
  form: SourceForm,
  saved: boolean,
  archive: boolean,
): SourceProblems {
  const empty = (value: string) => value.trim() === "";
  const repository: SourceProblems = saved
    ? empty(form.sourceId) ? { sourceId: "choose" } : {}
    : {
      ...(empty(form.address)
        ? { address: "address" }
        : httpsAddress(form.address) === null
        ? { address: "notHttps" }
        : {}),
      ...(empty(form.name)
        ? { name: "name" }
        : hasControlCharacter(form.name)
        ? { name: "nameCharacter" }
        : [...form.name.trim()].length > SOURCE_TEXT_LIMIT
        ? { name: "nameLong" }
        : {}),
      ...(empty(form.licence)
        ? { licence: "licence" }
        : [...form.licence.trim()].length > SOURCE_TEXT_LIMIT
        ? { licence: "licenceLong" }
        : {}),
    };
  return {
    ...repository,
    ...(folderAllowed(form.folder) ? {} : { folder: "folder" }),
    ...(!archive && empty(form.revision) ? { revision: "revision" } : {}),
  };
}

export function cleanFolder(folder: string): string {
  return folder.trim().replace(/^\/+|\/+$/g, "");
}

export function importedName(folder: string): string {
  return cleanFolder(folder).split("/").at(-1) || UNNAMED_IMPORT;
}

export type ImportFailure =
  | "invalid"
  | "invalidAtTop"
  | "invalidUpdate"
  | "invalidArchiveUpdate"
  | "invalidArchive"
  | "invalidArchiveAtTop"
  | "unavailable"
  | "unavailableArchive"
  | "timeout"
  | "origin"
  | "hostNotFound"
  | "limit"
  | "moved"
  | "missingRevision"
  | "shortCommit"
  | "removed"
  | "folder"
  | "other";

const FAILURE_KINDS: Readonly<Record<string, ImportFailure>> = {
  SOURCE_INVALID: "invalid",
  SOURCE_UNAVAILABLE: "unavailable",
  SOURCE_TIMEOUT: "timeout",
  SOURCE_ORIGIN_REJECTED: "origin",
  SOURCE_HOST_NOT_FOUND: "hostNotFound",
  SOURCE_LIMIT_EXCEEDED: "limit",
  SOURCE_REVISION_MISMATCH: "moved",
  SOURCE_REVISION_NOT_FOUND: "missingRevision",
  RESOURCE_NOT_FOUND: "removed",
  PRECONDITION_FAILED: "removed",
};

export type ProblemIssue = { readonly path?: unknown };

export function folderRefused(
  code: string | null,
  issues: readonly ProblemIssue[] | undefined,
): boolean {
  return code === "MALFORMED_REQUEST" &&
    (issues ?? []).some(({ path }) =>
      Array.isArray(path) ? path[0] === "path" : path === "/path"
    );
}

const SHORT_COMMIT = /^[0-9a-f]{4,39}$/i;

export function importFailureKind(
  code: string | null,
  folder: string,
  revision: string,
  archive: boolean,
): ImportFailure {
  const kind = FAILURE_KINDS[code ?? ""] ?? "other";
  if (archive && kind === "unavailable") return "unavailableArchive";
  if (archive && kind === "invalid") {
    return cleanFolder(folder) === ""
      ? "invalidArchiveAtTop"
      : "invalidArchive";
  }
  if (kind === "missingRevision" && SHORT_COMMIT.test(revision)) {
    return "shortCommit";
  }
  return kind === "invalid" && cleanFolder(folder) === ""
    ? "invalidAtTop"
    : kind;
}
