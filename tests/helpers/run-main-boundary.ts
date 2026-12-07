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
  apiExecs: string[];
  hostReads: string[];
};

export function runMainBoundary(script: string): RunMainBoundary {
  return {
    apiExecs: arrayBlock(script, "api_execs"),
    hostReads: arrayBlock(script, "host_reads"),
  };
}

export function runMainStarting(
  script: string,
  modulePath: string,
  repositoryRoot: string,
): string {
  const ownPath = "${BASH_SOURCE[0]}";
  const entry = "src/main.ts";
  const body = script.trimEnd();
  if (!body.includes(ownPath) || !body.endsWith(entry)) {
    throw new Error("RUN_MAIN_ENTRY_CHANGED");
  }
  const located = body.slice(0, -entry.length).replace(
    ownPath,
    `${repositoryRoot}/apps/server/scripts/run-main.sh`,
  );
  return `cd ${repositoryRoot}/apps/server\n${located}${modulePath}\n`;
}
