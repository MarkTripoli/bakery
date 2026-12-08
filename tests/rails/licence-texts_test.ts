import { readFile, readdir, stat } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import { test } from "node:test";

const root = decodeURIComponent(new URL("../../", import.meta.url).pathname);

const agplSha256 =
  "0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0";

const apacheSha256 =
  "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";

const sha256Hex = async (path: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await readFile(path),
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};

const permissive = [
  "cli",
  "contracts",
  "i18n",
  "integration-sdk",
  "workflow-sdk",
];

const permissiveData = ["docs/technical-design/api-catalog.json"];

const workspaceManifests = async (): Promise<string[]> => {
  const found = ["package.json"];
  for (const group of ["apps", "packages"]) {
    for (
      const entry of await readdir(`${root}${group}`, { withFileTypes: true })
    ) {
      const manifest = `${group}/${entry.name}/package.json`;
      if (entry.isDirectory() && await exists(`${root}${manifest}`)) {
        found.push(manifest);
      }
    }
  }
  return found.sort();
};

const sources = async function* (directory: string): AsyncGenerator<string> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) yield path;
  }
};

const permittedImport = (from: string, specifier: string): boolean => {
  if (specifier.startsWith("@bakery/")) {
    return permissive.includes(specifier.split("/")[1]);
  }
  if (!specifier.startsWith(".")) return true;
  const target = decodeURIComponent(
    new URL(specifier, `file://${from}`).pathname,
  ).slice(root.length);
  return permissiveData.includes(target) ||
    permissive.some((name) => target.startsWith(`packages/${name}/`));
};

test("root LICENSE is the verbatim AGPL-3.0 text", async () => {
  assertEquals(await sha256Hex(`${root}LICENSE`), agplSha256);
});

test("each permissive package carries the verbatim Apache-2.0 text", async () => {
  for (const name of permissive) {
    assertEquals(
      await sha256Hex(`${root}packages/${name}/LICENSE`),
      apacheSha256,
      name,
    );
  }
});

test("every workspace manifest declares its license", async () => {
  for (const manifest of await workspaceManifests()) {
    const { license } = JSON.parse(
      await readFile(`${root}${manifest}`, "utf8"),
    );
    const expected = permissive.some((name) =>
        manifest === `packages/${name}/package.json`
      )
      ? "Apache-2.0"
      : "AGPL-3.0-only";
    assertEquals(license, expected, manifest);
  }
});

test("permissive packages import nothing under the AGPL", async () => {
  const refused: string[] = [];
  for (const name of permissive) {
    for await (const path of sources(`${root}packages/${name}`)) {
      const text = await readFile(path, "utf8");
      for (
        const match of text.matchAll(
          /(?:from\s+|import\s*\(\s*|^\s*import\s+)"([^"]+)"/gm,
        )
      ) {
        if (!permittedImport(path, match[1])) {
          refused.push(`${path.slice(root.length)} -> ${match[1]}`);
        }
      }
    }
  }
  assertEquals(refused, []);
});

test("the repository carries one root licence file", async () => {
  for (const path of ["LICENSE.md", "COPYING", "LICENCE"]) {
    assert(!await exists(`${root}${path}`), `${path} must not exist`);
  }
});

test("NOTICE names both licenses and the commercial contact", async () => {
  const notice = await readFile(`${root}NOTICE`, "utf8");
  assert(notice.includes('"LICENSE"'), "NOTICE must name the root LICENSE");
  assert(notice.includes("AGPL-3.0-only"));
  assert(notice.includes("Apache License, Version 2.0"));
  assert(notice.includes("mark@trikesolutions.com"));
  for (const name of permissive) {
    assert(notice.includes(`packages/${name}`), `NOTICE must list ${name}`);
  }
  assert(
    !notice.includes("Elastic"),
    "NOTICE must not name the Elastic licence",
  );
});
