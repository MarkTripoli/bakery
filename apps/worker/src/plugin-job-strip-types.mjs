import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import process from "node:process";

const THE_JOB_REPORTS_THESE = new Set([
  "ERR_INVALID_TYPESCRIPT_SYNTAX",
  "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX",
]);

const entries = readdirSync(process.argv[2], {
  recursive: true,
  withFileTypes: true,
});
for (const entry of entries) {
  if (!entry.isFile() || !/\.[cm]?ts$/.test(entry.name)) continue;
  const path = join(entry.parentPath, entry.name);
  try {
    writeFileSync(path, stripTypeScriptTypes(readFileSync(path, "utf8")));
  } catch (error) {
    if (!THE_JOB_REPORTS_THESE.has(error.code)) throw error;
  }
}
