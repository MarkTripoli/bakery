import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { validateCatalogSources } from "../../packages/i18n/scripts/validate-catalogs.ts";

const locales = decodeURIComponent(
  new URL("../../packages/i18n/locales", import.meta.url).pathname,
);

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", [
    "-c",
    "user.name=merge-proof",
    "-c",
    "user.email=merge-proof@example.invalid",
    ...args,
  ], { cwd, encoding: "utf8" });
}

function addKeyAfter(file: string, after: string, key: string, text: string) {
  const lines = readFileSync(file, "utf8").split("\n");
  const at = lines.findIndex((line) => line.startsWith(`  "${after}"`));
  assert(at >= 0, `${after} is not in ${file}`);
  lines.splice(at + 1, 0, `  "${key}": "${text}",`);
  writeFileSync(file, lines.join("\n"));
}

test("two branches that add different English keys merge without touching a pseudo file", () => {
  const repo = mkdtempSync(join(tmpdir(), "pseudo-merge-"));
  try {
    cpSync(locales, join(repo, "locales"), { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "base");

    const english = join(repo, "locales", "en.json");
    const first = JSON.parse(readFileSync(english, "utf8")) as Record<
      string,
      string
    >;
    const keys = Object.keys(first);
    const early = keys.find((key) => key.startsWith("auth."));
    const late = keys.find((key) => key.startsWith("settings."));
    assert(early && late, "the base catalog has auth and settings keys");

    git(repo, "checkout", "-q", "-b", "add-auth-key");
    addKeyAfter(english, early, "auth.mergeProof", "Merge proof for auth");
    git(repo, "commit", "-q", "-am", "add an auth key");

    git(repo, "checkout", "-q", "main");
    git(repo, "checkout", "-q", "-b", "add-settings-key");
    addKeyAfter(english, late, "settings.mergeProof", "Merge proof for {name}");
    git(repo, "commit", "-q", "-am", "add a settings key");

    const touched = git(repo, "diff", "--name-only", "main", "add-settings-key")
      .trim().split("\n");
    assertEquals(touched, ["locales/en.json"]);

    git(repo, "merge", "--no-edit", "add-auth-key");

    const merged = (locale: string) =>
      readFileSync(join(repo, "locales", `${locale}.json`), "utf8");
    const mergedEnglish = JSON.parse(merged("en")) as Record<string, string>;
    assertEquals(mergedEnglish["auth.mergeProof"], "Merge proof for auth");
    assertEquals(
      mergedEnglish["settings.mergeProof"],
      "Merge proof for {name}",
    );
    assertEquals(
      validateCatalogSources({
        en: merged("en"),
        "en-XA": merged("en-XA"),
        "ar-XB": merged("ar-XB"),
      }),
      [],
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
