const root = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");

export const RUN_MAIN = `${root}/apps/server/scripts/run-main.sh`;
export const EXEC_BOUNDARY = `${root}/infra/exec-boundary/launch.sh`;

function arrayBlock(script: string, name: string): string[] {
  const match = new RegExp(`^${name}=\\(\\n([\\s\\S]*?)\\n\\)$`, "m").exec(
    script,
  );
  if (match === null) throw new Error(`RUN_MAIN_ARRAY_MISSING ${name}`);
  return match[1].split("\n").map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter(Boolean).map((entry) => entry.replaceAll("$repo_root", root));
}

export type RunMainBoundary = {
  serverExecs: string[];
  launcherExecs: string[];
  hostReads: string[];
};

export function runMainBoundary(script: string): RunMainBoundary {
  return {
    serverExecs: arrayBlock(script, "server_execs"),
    launcherExecs: arrayBlock(script, "launcher_execs"),
    hostReads: arrayBlock(script, "host_reads"),
  };
}
