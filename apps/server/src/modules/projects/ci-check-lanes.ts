export const CHECK_POLICY_COMMAND_LIMIT = 32;

export type CiCheckLane = {
  readonly id: string;
  readonly script: string;
};

export const CI_CHECK_LANES: readonly CiCheckLane[] = Object.freeze([
  { id: "rails", script: "test:rails" },
  {
    id: "rails-integration-boundaries",
    script: "rails:integration-boundaries",
  },
  { id: "rails-provider-literals", script: "rails:provider-literals" },
  { id: "provider-conformance", script: "test:provider" },
]);

export type CiLaneCommand = {
  readonly id: string;
  readonly argv: readonly string[];
};

function manifestScripts(
  manifest: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const scripts = manifest?.scripts;
  return scripts !== null && typeof scripts === "object" &&
      !Array.isArray(scripts)
    ? scripts as Record<string, unknown>
    : {};
}

function laneIsCovered(
  commands: readonly CiLaneCommand[],
  lane: CiCheckLane,
): boolean {
  return commands.some((command) =>
    command.id === lane.id || command.argv.includes(lane.script)
  );
}

export function detectCiLaneCommands(
  commands: readonly CiLaneCommand[],
  manifest: Record<string, unknown> | null | undefined,
): { id: string; argv: string[] }[] {
  const scripts = manifestScripts(manifest);
  const detected: { id: string; argv: string[] }[] = [];
  for (const lane of CI_CHECK_LANES) {
    if (typeof scripts[lane.script] !== "string") continue;
    if (laneIsCovered(commands, lane)) continue;
    if (commands.length + detected.length >= CHECK_POLICY_COMMAND_LIMIT) break;
    detected.push({ id: lane.id, argv: ["pnpm", lane.script] });
  }
  return detected;
}
