import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { WORKFLOW_PRESETS } from "../../packages/contracts/src/workflow-presets.ts";
import { CLAUDE_FREEFORM_TOOLS } from "../../apps/worker/src/claude-harness.ts";
import { CODEX_FREEFORM_TOOLS } from "../../apps/worker/src/codex-harness.ts";
import { PI_FREEFORM_TOOL_NAMES } from "../../apps/worker/src/pi-harness.ts";

const HARNESS_TOOLS: Readonly<Record<string, readonly string[]>> = {
  claude: CLAUDE_FREEFORM_TOOLS,
  codex: CODEX_FREEFORM_TOOLS,
  pi: Object.keys(PI_FREEFORM_TOOL_NAMES),
};

function requestedToolLists(
  value: unknown,
  path: string,
): [string, string[]][] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      requestedToolLists(item, `${path}[${index}]`)
    );
  }
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === "allowedTools" && Array.isArray(item)
      ? [[path, item.map(String)] as [string, string[]]]
      : requestedToolLists(item, `${path}.${key}`)
  );
}

const freeformSteps = WORKFLOW_PRESETS.flatMap((preset) =>
  requestedToolLists(preset.spec, preset.id)
);

test("every preset step that limits its agent's tools asks for some", () => {
  for (
    const id of ["content-factory", "video-factory", "deliver-oneshot"]
  ) {
    assertEquals(
      freeformSteps.some(([path]) => path.startsWith(`${id}.`)),
      true,
      id,
    );
  }
});

for (const [harness, accepted] of Object.entries(HARNESS_TOOLS)) {
  test(`every preset's freeform steps ask only for tools the ${harness} harness accepts`, () => {
    const refused = freeformSteps.flatMap(([path, tools]) =>
      tools.filter((tool) => !accepted.includes(tool)).map((tool) =>
        `${path}: ${tool}`
      )
    );
    assertEquals(refused, []);
  });
}
