import { execFileSync } from "node:child_process";

const ASK_TIMEOUT_MS = 5_000;

export function askDockerContext() {
  try {
    const host = execFileSync(
      "docker",
      ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
      {
        encoding: "utf8",
        timeout: ASK_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    return host === "" ? undefined : host;
  } catch {
    return undefined;
  }
}

export function resolveDockerHost(env, ask = askDockerContext) {
  const configured = env.DOCKER_HOST?.trim();
  return configured ? configured : ask();
}
