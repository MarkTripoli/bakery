import { z } from "zod";

export const FREEFORM_READ_ONLY_TOOLS = Object.freeze(
  ["Read", "Glob", "Grep"] as const,
);

export const FREEFORM_WEB_TOOLS = Object.freeze(
  ["WebSearch", "WebFetch"] as const,
);

export const FREEFORM_WRITE_TOOLS = Object.freeze(["Write", "Edit"] as const);

export const FREEFORM_RENDER_TOOL = "RenderMock" as const;

export const FREEFORM_DESIGN_TOOLS = Object.freeze(
  [
    ...FREEFORM_READ_ONLY_TOOLS,
    ...FREEFORM_WRITE_TOOLS,
    FREEFORM_RENDER_TOOL,
  ] as const,
);

export const FREEFORM_STEP_TOOLS = Object.freeze(
  [
    ...FREEFORM_READ_ONLY_TOOLS,
    ...FREEFORM_WEB_TOOLS,
    ...FREEFORM_WRITE_TOOLS,
    FREEFORM_RENDER_TOOL,
  ] as const,
);

export const FreeformStepToolSchema = z.enum(FREEFORM_STEP_TOOLS).describe(
  "One tool an agent.freeform step names in with.allowedTools. Read, Glob and Grep read the step's inputs. WebSearch and WebFetch search the web and read a web page. Write and Edit let the session create and change files, only inside the out/ folder of its own work directory; every file there is published as an artifact of the run when the session ends. RenderMock renders an HTML file from out/ to a PNG in out/ with a headless browser, and routes the step only to machines that report the browser capability. The Claude harness offers all of them; a harness that cannot offer one refuses the step with a typed fault.",
);
export type FreeformStepTool = z.infer<typeof FreeformStepToolSchema>;

export const FreeformStepToolsSchema = z.array(FreeformStepToolSchema).max(20)
  .describe(
    "The with.allowedTools of an agent.freeform step: the tools its session may use, and nothing else. Write, Edit and RenderMock change files only inside the out/ folder of the step's work directory, and every file there is published as an artifact of the run.",
  );

function namesTool(tools: unknown, tool: string): boolean {
  return Array.isArray(tools) &&
    tools.some((named) =>
      typeof named === "string" && named.toLowerCase() === tool.toLowerCase()
    );
}

export function freeformToolsWriteFiles(tools: unknown): boolean {
  return FREEFORM_WRITE_TOOLS.some((tool) => namesTool(tools, tool)) ||
    freeformToolsRenderMocks(tools);
}

export function freeformToolsRenderMocks(tools: unknown): boolean {
  return namesTool(tools, FREEFORM_RENDER_TOOL);
}
