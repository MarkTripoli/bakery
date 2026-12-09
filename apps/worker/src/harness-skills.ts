import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { serializePreparedSkillRoots } from "./executor.ts";
import type { JobAssignment, PreparedSkillContext } from "./types.ts";

export const INLINE_SKILL_BYTES_MAX = 256 * 1024;

export type HarnessSkills =
  | Readonly<{
    ok: true;
    directories: readonly string[];
    promptSection: string;
  }>
  | Readonly<{ ok: false; detail: string }>;

const NOT_STARTED = "no process started.";

export async function prepareHarnessSkills(options: {
  assignment: JobAssignment;
  stateDir?: string;
  preparedSkills?: PreparedSkillContext;
  canReadFiles?: boolean;
}): Promise<HarnessSkills> {
  const { assignment, preparedSkills, stateDir } = options;
  const roots = preparedSkills?.roots ?? [];
  if (assignment.skillRefs.length === 0 && roots.length === 0) {
    return { ok: true, directories: [], promptSection: "" };
  }
  if (stateDir === undefined) {
    return {
      ok: false,
      detail:
        `The step has skills but this worker has no state directory to hold them; ${NOT_STARTED}`,
    };
  }
  const sections: string[] = [];
  let inlined = 0;
  try {
    await serializePreparedSkillRoots(stateDir, assignment, preparedSkills);
    for (const root of roots) {
      const entry = join(root.rootPath, ...root.entryPath.split("/"));
      const bytes = await readFile(entry);
      const fits = inlined + bytes.byteLength <= INLINE_SKILL_BYTES_MAX;
      if (!fits && options.canReadFiles === false) {
        return {
          ok: false,
          detail:
            `The step's skills are too long to put in the prompt and the step has no tool that reads files; ${NOT_STARTED}`,
        };
      }
      if (fits) inlined += bytes.byteLength;
      sections.push(
        [
          `<skill folder="${root.rootPath}">`,
          fits
            ? bytes.toString("utf8").trimEnd()
            : `This skill is too long to show here. Read ${entry} before you start.`,
          "</skill>",
        ].join("\n"),
      );
    }
  } catch (error) {
    return {
      ok: false,
      detail: `The step's skills could not be verified (${
        error instanceof Error ? error.message : String(error)
      }); ${NOT_STARTED}`,
    };
  }
  return {
    ok: true,
    directories: roots.map((root) => root.rootPath),
    promptSection: [
      "\n\nSkills chosen for this step. Follow a skill when the work it describes comes up. Other files a skill names are in its folder.",
      ...sections,
    ].join("\n\n"),
  };
}
