import type { Translator } from "@bakery/i18n";
import type { FileSearchHit, StorageFolderItem } from "../../api/client.ts";
import { stepTitle } from "../task-timeline.ts";

/** The files page's address for a folder path: `/files` at the top, else `/files/projects/web`. */
export function filesHref(path: string): string {
  return path === "" ? "/files" : `/files${path}`;
}

/** The folder path a `/files/$` address names: `""` at the top, else `/projects/web`. */
export function folderPathOf(splat: string | undefined): string {
  const trimmed = (splat ?? "").split("/").filter((part) => part !== "").join(
    "/",
  );
  return trimmed === "" ? "" : `/${trimmed}`;
}

export function isOwnFolder(
  item: Pick<StorageFolderItem, "kind" | "path" | "policy">,
): boolean {
  return item.kind === "folder" && item.policy === "personal" &&
    /^\/users\/[^/]+$/.test(item.path);
}

/** The message that says what one top-level folder holds, by where it sits. */
export function rootNoteKey(item: StorageFolderItem) {
  if (item.policy === "personal") return "files.root.yours" as const;
  const top = item.path.split("/").filter((part) => part !== "")[0] ?? "";
  switch (top) {
    case "projects":
      return "files.root.projects" as const;
    case "shared":
      return "files.root.shared" as const;
    case "library":
      return "files.root.library" as const;
    case "connections":
      return "files.root.connections" as const;
    case "trash":
      return "files.root.trash" as const;
    case "system":
      return "files.root.system" as const;
    default:
      return null;
  }
}

export function folderName(t: Translator, item: StorageFolderItem): string {
  if (item.runFolder) return runFolderName(t, item, item.name);
  if (isOwnFolder(item)) return t("files.root.yoursName");
  const designed = item.parentId === null ? rootNameKey(item) : null;
  return designed !== null ? t(designed) : item.displayName ?? item.name;
}

/** The designed name of a top-level folder, by where it sits. */
export function rootNameKey(item: StorageFolderItem) {
  return topNameKey(
    item.path.split("/").filter((part) => part !== "")[0] ?? "",
  );
}

function topNameKey(top: string) {
  switch (top) {
    case "projects":
      return "files.root.name.projects" as const;
    case "shared":
      return "files.root.name.shared" as const;
    case "library":
      return "files.root.name.library" as const;
    case "connections":
      return "files.root.name.connections" as const;
    case "trash":
      return "files.root.name.trash" as const;
    case "system":
      return "files.root.name.system" as const;
    default:
      return null;
  }
}

/** A size as a number and the unit it reads in (1,024 to the step). */
export function sizeParts(bytes: number): {
  readonly value: number;
  readonly unit: "bytes" | "kilobytes" | "megabytes" | "gigabytes";
} {
  if (bytes < 1024) return { value: bytes, unit: "bytes" };
  if (bytes < 1024 ** 2) return { value: bytes / 1024, unit: "kilobytes" };
  if (bytes < 1024 ** 3) return { value: bytes / 1024 ** 2, unit: "megabytes" };
  return { value: bytes / 1024 ** 3, unit: "gigabytes" };
}

type RunFolderPlace = Pick<
  StorageFolderItem,
  "runFolder" | "runNumber" | "runStepKey" | "runStepPasses" | "runStepReview"
>;

export function runFolderName(
  t: Translator,
  folder: RunFolderPlace,
  name: string,
): string {
  if (folder.runFolder === "runs") return t("files.runs.all");
  if (folder.runFolder === "run") {
    return t("files.runs.one", { number: folder.runNumber ?? 0 });
  }
  if (folder.runFolder !== "step") return name;
  return stepTitle(t, {
    stepKey: folder.runStepKey ?? name,
    passes: folder.runStepPasses,
    review: folder.runStepReview,
  });
}

export function searchPlace(
  hit: Pick<FileSearchHit, "path" | "folderNames" | "folderRuns">,
  t: Translator,
): string {
  const folders = hit.folderNames.map((name, index) => {
    const run = hit.folderRuns?.find((folder) => folder.index === index);
    return run === undefined ? name : runFolderName(t, run, name);
  });
  if (/^\/users\/[^/]+\//.test(hit.path)) {
    return [t("files.root.yoursName"), ...folders.slice(2)].join(" / ");
  }
  const [top, ...below] = folders;
  if (top === undefined) return t("files.breadcrumb.root");
  const key = topNameKey(top);
  return [key === null ? top : t(key), ...below].join(" / ");
}

const ARTIFACT_KINDS = [
  "attachment",
  "check",
  "design",
  "image",
  "log",
  "other",
  "patch",
  "plan",
  "research",
  "review",
] as const;

const LIBRARY_KINDS = [
  "agent",
  "kind",
  "package",
  "skill",
  "workflow",
] as const;

export type KindNameKey =
  | `files.kind.artifact.${(typeof ARTIFACT_KINDS)[number]}`
  | `files.library.kind.${(typeof LIBRARY_KINDS)[number]}`;

export function sentenceCased(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function kindText(
  kind: string,
  translate: (key: KindNameKey) => string,
): string {
  const artifact = ARTIFACT_KINDS.find((known) => known === kind);
  if (artifact !== undefined) {
    return translate(`files.kind.artifact.${artifact}`);
  }
  const library = LIBRARY_KINDS.find((known) => known === kind);
  if (library !== undefined) return translate(`files.library.kind.${library}`);
  return sentenceCased(kind);
}
