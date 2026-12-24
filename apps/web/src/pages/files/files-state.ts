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

export function isOtherRoot(item: Pick<StorageFolderItem, "path">): boolean {
  const top = item.path.split("/").filter((part) => part !== "")[0];
  return top === "trash" || top === "system";
}

/** The designed name of a top-level folder, by where it sits. */
export function rootNameKey(item: StorageFolderItem) {
  return topNameKey(
    item.path.split("/").filter((part) => part !== "")[0] ?? "",
  );
}

export function topNameKey(top: string) {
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

export function isLibraryModelPath(path: string): boolean {
  return path === "/library/agents" || path.startsWith("/library/agents/");
}

export function isLibraryModel(
  item: { readonly path: string; readonly kind: string | null },
): boolean {
  return isLibraryModelPath(item.path) ||
    (item.path.startsWith("/library/") && item.kind === "agent");
}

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

export type ItemKindKey =
  | KindNameKey
  | "files.kind.folder"
  | "files.preview.facts.image"
  | "files.preview.facts.video"
  | "files.preview.facts.audio"
  | "files.preview.facts.text"
  | "files.preview.facts.pdf"
  | "files.preview.facts.unknown";

export function itemKindText(
  item: Pick<StorageFolderItem, "kind" | "kindName" | "mediaType">,
  translate: (key: ItemKindKey) => string,
): string {
  if (item.kind === "folder") return translate("files.kind.folder");
  if (item.kindName) return kindText(item.kindName, translate);
  const type = (item.mediaType ?? "").split(";", 1)[0]!.trim().toLowerCase();
  if (type.startsWith("image/")) return translate("files.preview.facts.image");
  if (type.startsWith("video/")) return translate("files.preview.facts.video");
  if (type.startsWith("audio/")) return translate("files.preview.facts.audio");
  if (type === "application/pdf") return translate("files.preview.facts.pdf");
  if (type.startsWith("text/") || type.endsWith("json")) {
    return translate("files.preview.facts.text");
  }
  return translate("files.preview.facts.unknown");
}
