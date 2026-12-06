import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = mkdtempSync(join(tmpdir(), "bakery-theme-bootstrap-"));
const result = spawnSync(
  "pnpm",
  ["--dir", "apps/web", "build:theme-bootstrap"],
  {
    cwd: root,
    env: { ...process.env, THEME_BOOTSTRAP_OUT_DIR: output },
    stdio: ["ignore", "ignore", "pipe"],
    encoding: "utf8",
  },
);
if (result.status !== 0) {
  throw new Error(result.stderr);
}

const expected = readFileSync(join(root, "apps/web/public/theme-bootstrap.js"));
const actual = readFileSync(join(output, "theme-bootstrap.js"));
if (!expected.equals(actual)) {
  throw new Error(
    "theme-bootstrap.js is out of date; run build:theme-bootstrap",
  );
}
