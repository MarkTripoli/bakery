import type {
  AgentDefinitionResponse,
  WorkflowDefinitionResponse,
  WorkflowPresetResponse,
} from "../../api/client.ts";
import { treeOf } from "./workflow-tree.ts";

/** The lists the Library offers. */
export type LibraryTab =
  | "workflows"
  | "agents"
  | "skills"
  | "memory"
  | "evaluations";

/** The tab a `?tab=` value names; anything else is Workflows. */
export function libraryTab(value: unknown): LibraryTab {
  return value === "agents" || value === "skills" || value === "memory" ||
      value === "evaluations"
    ? value
    : "workflows";
}

/** What a workflow or agent of the organization is doing now, in one badge. */
export type DefinitionBadge = "inUse" | "turnedOff" | "noVersionInUse";

/**
 * Turned off wins over everything; with no version in use it cannot be chosen
 * for new tasks. The server serves exactly these two facts on the definition.
 */
export function definitionBadge(
  definition: { readonly enabled: boolean; readonly activeVersionId: unknown },
): DefinitionBadge {
  if (!definition.enabled) return "turnedOff";
  return definition.activeVersionId === null ||
      definition.activeVersionId === undefined
    ? "noVersionInUse"
    : "inUse";
}

/** The definitions in name order, so the list does not move when one is changed. */
export function byName<
  Row extends WorkflowDefinitionResponse | AgentDefinitionResponse,
>(rows: readonly Row[]): Row[] {
  return [...rows].sort((a, b) =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  );
}

/** The built-in presets in the order the server gives them, with how many steps each runs. */
export function presetSteps(preset: WorkflowPresetResponse): number {
  return treeOf(preset.definition).stepCount;
}

export function presetDeclaresGates(definition: unknown): boolean {
  const inputs = typeof definition === "object" && definition !== null
    ? (definition as { readonly inputs?: unknown }).inputs
    : undefined;
  return typeof inputs === "object" && inputs !== null &&
    Object.hasOwn(inputs, "gates");
}

/** The glyph on a built-in workflow's tile. */
export function presetTileGlyph(
  id: string,
): "code" | "shield" | "lanes" | "plan" {
  switch (id) {
    case "fixed-coding":
      return "code";
    case "fixed-coding-reviewed":
      return "shield";
    case "deliver-oneshot":
      return "plan";
    default:
      return "lanes";
  }
}

/** The workflows whose name or description holds the words typed, in the order given. */
export function workflowsMatching<
  Row extends { readonly name: string; readonly description?: string | null },
>(rows: readonly Row[], text: string): Row[] {
  const words = text.trim().toLowerCase().split(/\s+/).filter((word) =>
    word !== ""
  );
  if (words.length === 0) return [...rows];
  return rows.filter((row) => {
    const haystack = `${row.name} ${row.description ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
