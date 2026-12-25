import { join } from "node:path";
import { rmSync, chmodSync, writeFileSync } from "node:fs";
import { makeTempDirSync } from "./temp.ts";

const created: string[] = [];
let cleanupRegistered = false;

function registerCleanup(): void {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  globalThis.addEventListener("unload", () => {
    for (const path of created) {
      try {
        rmSync(path, { recursive: true });
      } catch {
        // Already removed by the test.
      }
    }
  });
}

/**
 * Creates a synthetic harness credential source directory holding one auth
 * file (`auth.json` for Codex and Pi, `.credentials.json` for Claude) and
 * returns its path. Removed when the test process exits. The bytes are
 * synthetic; a test may pass its own to track a secret.
 */
export function syntheticAuthSource(
  file: "auth.json" | ".credentials.json" | "models.json",
  contents = `{"synthetic-auth":"${crypto.randomUUID()}"}`,
): string {
  registerCleanup();
  const dir = makeTempDirSync({ prefix: "bakery-synthetic-auth-" });
  created.push(dir);
  chmodSync(dir, 0o700);
  writeFileSync(join(dir, file), contents);
  return dir;
}

/**
 * Shell prelude every fake `claude` starts with: the adapter probes
 * `claude --version` before it resumes or runs anything.
 */
export const FAKE_CLAUDE_VERSION_PRELUDE =
  `if [ "\${1:-}" = "--version" ]; then echo '2.1.0 (Claude Code)'; exit 0; fi`;

const SYNTHETIC_CLAUDE_SIGN_IN = {
  accessToken: "sk-ant-oat01-SYNTHETIC-access-0123456789abcdef",
  refreshToken: "sk-ant-ort01-SYNTHETIC-refresh-0123456789abcdef",
  expiresAt: 4_102_444_800_000,
  scopes: ["user:inference"],
};

export const SYNTHETIC_CLAUDE_CREDENTIALS = JSON.stringify({
  claudeAiOauth: SYNTHETIC_CLAUDE_SIGN_IN,
});

export const SYNTHETIC_CLAUDE_STEP_COPY = JSON.stringify({
  claudeAiOauth: {
    accessToken: SYNTHETIC_CLAUDE_SIGN_IN.accessToken,
    expiresAt: SYNTHETIC_CLAUDE_SIGN_IN.expiresAt,
    scopes: SYNTHETIC_CLAUDE_SIGN_IN.scopes,
  },
});

/** Synthetic Pi `auth.json` (valid JSON, like the real file). */
export const SYNTHETIC_PI_AUTH = JSON.stringify({
  anthropic: {
    type: "oauth",
    access: "pi-SYNTHETIC-access-0123456789abcdef",
    refresh: "pi-SYNTHETIC-refresh-0123456789abcdef",
  },
});
