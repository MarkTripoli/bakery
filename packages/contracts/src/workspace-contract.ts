import { z } from "zod";
import { canonicalJson, sha256Hex } from "./workflow-compiler/canonical.ts";

export const WORKSPACE_KINDS = Object.freeze(["files", "repository"] as const);
export const WORKSPACE_ACCESS = Object.freeze(["read", "write"] as const);
export const WORKSPACE_REVISION_PREFIX = "files:sha256:";

export const WorkspaceKindSchema = z.enum(WORKSPACE_KINDS).describe(
  "How a workspace stores its files: files is a plain tree owned by the kernel, repository is the software-delivery pack's git checkout.",
);

export const WorkspaceAccessSchema = z.enum(WORKSPACE_ACCESS).describe(
  "Whether a step may only read its mount of the workspace or may also write it and capture a new revision.",
);

export const WorkspaceNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)
  .describe(
    "Alias a workflow uses for one workspace, lower case letters, digits and underscores only; $workspace.<name>.revision reads its current revision.",
  );

export const WorkspaceDeclarationSchema = z.object({
  name: WorkspaceNameSchema,
  access: WorkspaceAccessSchema,
}).strict().describe(
  "What a step or lane declares about one workspace: its alias and whether it reads or writes it.",
);

export const WorkspaceRevisionSchema = z.string().min(1).max(200).describe(
  "Opaque content address a workspace kind supplies; a files workspace uses the digest of its manifest and a repository workspace uses a commit.",
);

export const WorkspaceCaptureSchema = z.object({
  workspace: WorkspaceNameSchema,
  baseRevision: WorkspaceRevisionSchema,
  revision: WorkspaceRevisionSchema,
}).strict().describe(
  "A writer's capture of a mount into a new revision, naming the revision the writer started from.",
);

const isPlainCharacter = (character: string) => {
  const code = character.codePointAt(0) ?? 0;
  return code > 0x1f && code !== 0x7f;
};

const isPathPart = (part: string) =>
  part !== "" && part !== "." && part !== ".." &&
  [...part].every(isPlainCharacter);

export const FilesManifestPathSchema = z.string().min(1).refine(
  (value) => value.split("/").every(isPathPart),
  "Path must be relative, without empty, dot or dot-dot segments or control characters.",
).describe("Relative path of one file inside a files workspace.");

export const FilesManifestEntrySchema = z.object({
  path: FilesManifestPathSchema,
  fileVersionId: z.uuid().describe(
    "Immutable storage file version that holds this file's bytes.",
  ),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).describe(
    "Lowercase SHA-256 digest of the file's bytes.",
  ),
}).strict().describe("One file of a files workspace revision.");

export const FilesManifestSchema = z.object({
  entries: z.array(FilesManifestEntrySchema).describe(
    "Every file of the workspace at one revision.",
  ),
}).strict().superRefine((manifest, context) => {
  const seen = new Set<string>();
  for (const entry of manifest.entries) {
    const folded = entry.path.toLowerCase();
    if (seen.has(folded)) {
      context.addIssue({
        code: "custom",
        message: "Two entries name the same path, ignoring case.",
        path: ["entries"],
      });
      return;
    }
    seen.add(folded);
  }
}).describe(
  "The files of a files workspace at one revision: paths, file versions and hashes.",
);

export type WorkspaceAccess = z.output<typeof WorkspaceAccessSchema>;
export type WorkspaceDeclaration = z.output<typeof WorkspaceDeclarationSchema>;
export type WorkspaceCapture = z.output<typeof WorkspaceCaptureSchema>;
export type FilesManifest = z.output<typeof FilesManifestSchema>;

export async function filesWorkspaceRevision(
  manifest: FilesManifest,
): Promise<string> {
  const entries = [...manifest.entries].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0
  );
  return `${WORKSPACE_REVISION_PREFIX}${await sha256Hex(
    canonicalJson({ entries }),
  )}`;
}

export type CaptureRefusal =
  | "WORKSPACE_BASE_STALE"
  | "WORKSPACE_REVISION_UNCHANGED"
  | "WORKSPACE_READ_ONLY";

export type CaptureJudgement =
  | Readonly<{ ok: true; head: string }>
  | Readonly<{ ok: false; code: CaptureRefusal }>;

export function judgeCapture(
  head: string,
  capture: Pick<WorkspaceCapture, "baseRevision" | "revision">,
  access: WorkspaceDeclaration["access"],
): CaptureJudgement {
  if (access !== "write") return { ok: false, code: "WORKSPACE_READ_ONLY" };
  if (capture.baseRevision !== head) {
    return { ok: false, code: "WORKSPACE_BASE_STALE" };
  }
  if (capture.revision === head) {
    return { ok: false, code: "WORKSPACE_REVISION_UNCHANGED" };
  }
  return { ok: true, head: capture.revision };
}

export function effectiveWorkspaceAccess(
  role: "reviewer" | "writer" | "agent",
  declared: WorkspaceDeclaration["access"],
): WorkspaceDeclaration["access"] {
  return role === "reviewer" ? "read" : declared;
}

export type ConcurrentWorkspaceUse = Readonly<{
  step: string;
  workspace: WorkspaceDeclaration;
}>;

export function conflictingWriters(
  concurrent: readonly ConcurrentWorkspaceUse[],
): ReadonlyMap<string, readonly string[]> {
  const writers = new Map<string, string[]>();
  for (const { step, workspace } of concurrent) {
    if (workspace.access !== "write") continue;
    writers.set(workspace.name, [...(writers.get(workspace.name) ?? []), step]);
  }
  return new Map([...writers].filter(([, steps]) => steps.length > 1));
}
