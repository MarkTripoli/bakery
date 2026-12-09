import { join } from "node:path";
import { BUILD_TRUST_DIRECTORY, BUILD_TRUST_FILE } from "./build-trust.ts";

export const WORKER_START_FILE = "bakery-worker-start";
export const STAGING_DIRECTORY = "staging";
const CANDIDATE_DIRECTORY = "candidate";
export const CANDIDATE_FILE = `${CANDIDATE_DIRECTORY}/bakery-worker`;
export const SIGNED_MANIFEST_FILE = "signed-manifest.json";
const PREVIOUS_RELEASE_FILE = "previous-release.json";
export const UPDATE_REQUEST_FILE = "update-request.json";
export const UPDATE_TRIAL_FILE = "update-trial.json";
export const UPDATE_ROLLED_BACK_FILE = "update-rolled-back.json";
const ROLLBACK_AFTER_STARTS = 3;
export const ROLLED_BACK_INTEGRITY = "integrity";
export const BUILD_REFUSED_EXIT_CODE = 65;
export const BUILD_REFUSED_MESSAGE =
  "The Bakery worker build on this machine does not match its signed record, so it was not started. Link this machine again.";

export function workerStartPath(root: string): string {
  return join(root, WORKER_START_FILE);
}

const START_PROGRAM: readonly string[] = [
  'import { createHash, createPublicKey, verify } from "node:crypto";',
  'import { lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  "const root = process.argv[1];",
  'const state = join(root, "state");',
  "const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;",
  'const SPKI = Buffer.from("302a300506032b6570032100", "hex");',
  "const plainFile = (path) => { try { return lstatSync(path).isFile() ? readFileSync(path) : null; } catch { return null; } };",
  'const json = (path) => { const bytes = plainFile(path); if (bytes === null || bytes.length > 131072) return null; try { return JSON.parse(bytes.toString("utf8")); } catch { return null; } };',
  'const record = (path, value) => { const staged = path + "." + process.pid + ".tmp"; writeFileSync(staged, JSON.stringify(value) + "\\n", { mode: 0o600 }); renameSync(staged, path); };',
  `const pin = json(join(root, ${JSON.stringify(BUILD_TRUST_DIRECTORY)}, ${
    JSON.stringify(BUILD_TRUST_FILE)
  }));`,
  "const signatureHolds = (signedText, facts, digest, size) => {",
  '  if (pin === null || typeof pin.keyId !== "string" || typeof pin.publicKey !== "string") return false;',
  "  let envelope;",
  "  try { envelope = JSON.parse(signedText); } catch { return false; }",
  '  if (envelope === null || typeof envelope !== "object" || envelope.keyId !== pin.keyId || typeof envelope.payload !== "string" || typeof envelope.signature !== "string") return false;',
  '  const payload = Buffer.from(envelope.payload, "base64");',
  "  let valid = false;",
  '  try { valid = verify(null, payload, createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(pin.publicKey, "base64")]), format: "der", type: "spki" }), Buffer.from(envelope.signature, "base64")); } catch { return false; }',
  "  if (!valid) return false;",
  "  let manifest;",
  '  try { manifest = JSON.parse(payload.toString("utf8")); } catch { return false; }',
  "  const entry = manifest?.targets?.[facts.target];",
  "  return manifest?.release === facts.release && entry?.sha256 === digest && entry?.size === size;",
  "};",
  "const check = (directory) => {",
  '  const binary = plainFile(join(directory, "bakery-worker"));',
  '  const facts = json(join(directory, "release.json"));',
  '  if (binary === null || facts === null || typeof facts.release !== "string" || typeof facts.target !== "string") return null;',
  '  const digest = createHash("sha256").update(binary).digest("hex");',
  "  if (facts.sha256 !== digest || facts.size !== binary.length) return null;",
  `  const signed = plainFile(join(directory, ${
    JSON.stringify(SIGNED_MANIFEST_FILE)
  }));`,
  "  if (signed === null) return pin === null ? { binary, facts, signed: null } : null;",
  '  return signatureHolds(signed.toString("utf8"), facts, digest, binary.length) ? { binary, facts, signed } : null;',
  "};",
  'const releaseDirectory = (name) => join(root, "releases", name);',
  'const currentName = () => { try { const match = /^releases\\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/.exec(readlinkSync(join(root, "current"))); return match ? match[1] : null; } catch { return null; } };',
  'const point = (name) => { const pending = join(root, ".current-start-" + process.pid); rmSync(pending, { force: true }); symlinkSync(join("releases", name), pending); renameSync(pending, join(root, "current")); };',
  'const version = (name) => name.replace(/-linux-[A-Za-z0-9_]+$/, "");',
  `const trialPath = join(state, ${JSON.stringify(UPDATE_TRIAL_FILE)});`,
  `const rolledBackPath = join(state, ${
    JSON.stringify(UPDATE_ROLLED_BACK_FILE)
  });`,
  `const requestPath = join(state, ${JSON.stringify(UPDATE_REQUEST_FILE)});`,
  `const previousPath = join(root, ${JSON.stringify(PREVIOUS_RELEASE_FILE)});`,
  "const rollBack = (from, to, why) => { point(from); record(rolledBackPath, why === undefined ? { version: version(to) } : { version: version(to), reason: why }); rmSync(trialPath, { force: true }); return from; };",
  "let current = currentName();",
  'if (current === null) { process.stderr.write("REFUSED\\n"); process.exit(EXIT); }',
  `mkdirSync(join(root, ${
    JSON.stringify(STAGING_DIRECTORY)
  }), { recursive: true, mode: 0o755 });`,
  `mkdirSync(join(root, ${
    JSON.stringify(CANDIDATE_DIRECTORY)
  }), { recursive: true, mode: 0o755 });`,
  `const candidatePath = join(root, ${JSON.stringify(CANDIDATE_FILE)});`,
  'if (plainFile(candidatePath) === null) { rmSync(candidatePath, { recursive: true, force: true }); writeFileSync(candidatePath, "", { mode: 0o755 }); }',
  "const request = json(requestPath);",
  "rmSync(requestPath, { force: true });",
  'if (request !== null && typeof request.to === "string" && NAME.test(request.to) && request.to !== current) {',
  `  const staged = join(root, ${
    JSON.stringify(STAGING_DIRECTORY)
  }, request.to);`,
  "  const verified = pin === null ? null : check(staged);",
  "  if (verified !== null && verified.signed !== null) {",
  "    const target = releaseDirectory(request.to);",
  '    const pending = target + "." + process.pid + ".tmp";',
  "    rmSync(pending, { recursive: true, force: true });",
  "    mkdirSync(pending, { mode: 0o755 });",
  '    writeFileSync(join(pending, "bakery-worker"), verified.binary, { mode: 0o755 });',
  '    writeFileSync(join(pending, "release.json"), JSON.stringify(verified.facts, null, 2) + "\\n", { mode: 0o644 });',
  `    writeFileSync(join(pending, ${
    JSON.stringify(SIGNED_MANIFEST_FILE)
  }), verified.signed, { mode: 0o644 });`,
  "    rmSync(target, { recursive: true, force: true });",
  "    renameSync(pending, target);",
  "    record(previousPath, { name: current });",
  "    record(trialPath, { from: current, to: request.to, starts: 0 });",
  "    point(request.to);",
  "    current = request.to;",
  "  } else {",
  "    record(rolledBackPath, { version: version(request.to), reason: INTEGRITY });",
  "  }",
  "  rmSync(staged, { recursive: true, force: true });",
  "}",
  "const trial = json(trialPath);",
  'if (trial !== null && trial.to === current && typeof trial.from === "string" && NAME.test(trial.from)) {',
  "  const starts = (Number.isInteger(trial.starts) ? trial.starts : 0) + 1;",
  "  if (starts >= STARTS && check(releaseDirectory(trial.from)) !== null) current = rollBack(trial.from, trial.to);",
  "  else record(trialPath, { from: trial.from, to: trial.to, starts });",
  "}",
  "if (check(releaseDirectory(current)) === null) {",
  "  const previous = json(previousPath)?.name;",
  '  if (typeof previous === "string" && NAME.test(previous) && previous !== current && check(releaseDirectory(previous)) !== null) {',
  "    current = rollBack(previous, current, INTEGRITY);",
  "  } else {",
  '    process.stderr.write("REFUSED\\n");',
  "    process.exit(EXIT);",
  "  }",
  "}",
  "process.stdout.write(current);",
];

function quoted(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function workerStartProgram(): string {
  return START_PROGRAM.join("\n")
    .replaceAll("REFUSED", BUILD_REFUSED_MESSAGE)
    .replaceAll("EXIT", String(BUILD_REFUSED_EXIT_CODE))
    .replaceAll("STARTS", String(ROLLBACK_AFTER_STARTS))
    .replaceAll("INTEGRITY", JSON.stringify(ROLLED_BACK_INTEGRITY));
}

export function renderWorkerStart(node: string): string {
  const program = workerStartProgram();
  if (program.includes("'")) throw new Error("WORKER_START_PROGRAM_QUOTE");
  return [
    "#!/bin/sh",
    "set -u",
    'root=$(dirname "$(readlink -f "$0")")',
    "release=$(" + quoted(node) + " --input-type=module -e '" + program +
    '\' "$root") || exit $?',
    'exec "$root/releases/$release/bakery-worker" "$@"',
    "",
  ].join("\n");
}
