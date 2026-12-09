import { SkillCache } from "../../apps/worker/src/skill-cache.ts";
import { SkillMaterializer } from "../../apps/worker/src/skill-materializer.ts";
import type {
  JobAssignment,
  PreparedSkillContext,
} from "../../apps/worker/src/types.ts";
import { createFakeSkillFixture } from "./worker-skill-materialization.ts";

export const PINNED_SKILL_TEXT = "# exact worker skill";

export async function pinnedSkill(
  stateDir: string,
  assignment: JobAssignment,
): Promise<{ assignment: JobAssignment; prepared: PreparedSkillContext }> {
  const fixture = await createFakeSkillFixture();
  const skilled = {
    ...assignment,
    skillRefs: fixture.request.assignment.skillRefs,
  } as JobAssignment;
  const prepared = await new SkillMaterializer(
    new SkillCache(stateDir),
    fixture.client,
  ).prepare({
    assignment: skilled,
    workerSessionId: skilled.workerSessionId!,
    workerSessionGeneration: skilled.workerSessionGeneration!,
  }, new AbortController().signal);
  return { assignment: skilled, prepared };
}
