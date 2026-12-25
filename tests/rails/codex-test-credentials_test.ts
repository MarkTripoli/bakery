import { test as nodeTest } from "node:test";
import { readdir, readFile as readSourceFile } from "node:fs/promises";
import process from "node:process";
import { readFileSync } from "node:fs";
import { assert, assertEquals } from "../helpers/assert.ts";
import { join, posix } from "node:path";
import { CODEX_TEST_AUTH_DIR_ENV } from "../helpers/codex-harness.ts";
import { commandOutput } from "../helpers/command-output.ts";

// #207: nothing in the tests may reach the operator's own Codex login except
// through the one door in tests/helpers/codex-harness.ts, which requires an
// explicit opt-in (BAKERY_TEST_CODEX_AUTH_DIR) naming a dedicated directory.
// The gate's behavior is covered in tests/unit/codex-test-credential-gate_test.ts;
// this rail is read-only, like its lane. The scan is textual: it cannot tell code
// from a string that merely mentions a name (a test title that says "CODEX_HOME"
// is flagged like a read of it), so a file that only talks about these names is
// allowed by name below, with its reason. Comments are not code and are ignored.

const REPO = new URL("../../", import.meta.url).pathname;

nodeTest(
  "the real gate, run with no opt-in, skips without reading the login or starting anything",
  async () => {
    const sentinel = "/nonexistent-operator-sentinel";
    const helper = new URL("tests/helpers/codex-harness.ts", `file://${REPO}`);
    const code = `import { codexHarnessAvailable } from ${
      JSON.stringify(helper.href)
    };\nconsole.log(JSON.stringify(await codexHarnessAvailable()));`;
    const output = await commandOutput(process.execPath, {
      args: [...permittedToRead([REPO]), ...hookedEvalArgs(code)],
      env: {
        HOME: sentinel,
        CODEX_HOME: `${sentinel}/.codex`,
        BAKERY_CODEX_AUTH_SOURCE_DIR: `${sentinel}/.codex`,
        [CODEX_TEST_AUTH_DIR_ENV]: "",
      },
    });
    const stderr = new TextDecoder().decode(output.stderr);
    assert(output.success, `the gate touched something it may not: ${stderr}`);
    const said = JSON.parse(new TextDecoder().decode(output.stdout));
    assert(typeof said === "string", "the gate must skip, not pass");
    assert(said.includes(CODEX_TEST_AUTH_DIR_ENV), said);
  },
);

// --- nothing else in the tests may reach the operator's login

const SCANNED = /\.[cm]?[jt]sx?$/;

/**
 * Drops comments, so a decoy in one cannot satisfy or hide a match. It is a
 * small scanner and not a regex because a comment marker inside a string, a
 * template or a regular expression is not a comment: a string such as `"x/*y"`
 * must not swallow the code after it. Anything it cannot scan to the end throws, so a
 * confusing file is reported instead of passing unread.
 */
export function withoutComments(source: string, blankLiterals = false): string {
  const n = source.length;
  const out: string[] = [];
  let i = 0;
  const fail = (what: string): never => {
    throw new Error(`cannot scan source: ${what}`);
  };
  const REGEX_AFTER = new Set("(,=:[!&|?{};+-*%<>~^".split(""));
  const REGEX_KEYWORDS = new Set([
    "return",
    "typeof",
    "case",
    "in",
    "of",
    "delete",
    "void",
    "throw",
    "new",
    "else",
    "do",
    "yield",
    "await",
  ]);

  function blank(literal: string): string {
    if (!blankLiterals) return literal;
    return literal[0] + " ".repeat(literal.length - 2) + literal.at(-1);
  }

  function startsRegex(): boolean {
    let j = i - 1;
    while (j >= 0 && /\s/.test(source[j]!)) j--;
    if (j < 0) return true;
    if (REGEX_AFTER.has(source[j]!)) return true;
    let k = j;
    while (k >= 0 && /[A-Za-z_$]/.test(source[k]!)) k--;
    return k < j && REGEX_KEYWORDS.has(source.slice(k + 1, j + 1));
  }

  function template(): void {
    while (i < n) {
      const c = source[i]!;
      if (c === "\\") {
        out.push(blankLiterals ? "  " : source.slice(i, i + 2));
        i += 2;
      } else if (c === "`") {
        out.push(c);
        i++;
        return;
      } else if (c === "$" && source[i + 1] === "{") {
        out.push("${");
        i += 2;
        code(true);
      } else {
        out.push(blankLiterals && c !== "\n" ? " " : c);
        i++;
      }
    }
    fail("unterminated template literal");
  }

  function code(inExpression: boolean): void {
    let depth = 0;
    while (i < n) {
      const c = source[i]!;
      const next = source[i + 1];
      if (c === "/" && next === "/") {
        while (i < n && source[i] !== "\n") i++;
      } else if (c === "/" && next === "*") {
        const end = source.indexOf("*/", i + 2);
        if (end < 0) fail("unterminated block comment");
        out.push(source.slice(i, end + 2).replace(/[^\n]/g, " "));
        i = end + 2;
      } else if (c === '"' || c === "'") {
        const start = i++;
        while (i < n && source[i] !== c) {
          if (source[i] === "\n") fail("unterminated string");
          i += source[i] === "\\" ? 2 : 1;
        }
        if (i >= n) fail("unterminated string");
        out.push(blank(source.slice(start, ++i)));
      } else if (c === "`") {
        out.push(c);
        i++;
        template();
      } else if (c === "/" && startsRegex()) {
        const start = i++;
        let inClass = false;
        while (i < n && (source[i] !== "/" || inClass)) {
          if (source[i] === "\n") fail("unterminated regular expression");
          if (source[i] === "\\") i++;
          else if (source[i] === "[") inClass = true;
          else if (source[i] === "]") inClass = false;
          i++;
        }
        if (i >= n) fail("unterminated regular expression");
        i++;
        while (i < n && /[a-z]/.test(source[i]!)) i++;
        out.push(
          blankLiterals ? " ".repeat(i - start) : source.slice(start, i),
        );
      } else if (c === "{") {
        depth++;
        out.push(c);
        i++;
      } else if (c === "}") {
        if (inExpression && depth === 0) {
          out.push(c);
          i++;
          return;
        }
        depth--;
        out.push(c);
        i++;
      } else {
        out.push(c);
        i++;
      }
    }
    if (inExpression) fail("unterminated template expression");
  }

  code(false);
  return out.join("");
}

nodeTest(
  "the comment scanner drops comments, keeps strings, and never lets one hide the other",
  () => {
    const keeps = (source: string, needle: string) =>
      assert(withoutComments(source).includes(needle), `lost ${needle}`);
    const drops = (source: string, needle: string) =>
      assert(!withoutComments(source).includes(needle), `kept ${needle}`);

    keeps(`const glob = "src/**/*.ts"; reachLogin();`, "reachLogin();");
    keeps(
      `const glob = 'a/*b'; reachLogin(); const c = "*/";`,
      "reachLogin();",
    );
    keeps(`const url = "http://x"; reachLogin();`, "reachLogin();");
    keeps("const t = `a/*${1}`; reachLogin(); // end", "reachLogin();");
    keeps("const t = `${ `}` }`; reachLogin();", "reachLogin();");
    keeps(`const re = /["'\\/*]/g; reachLogin();`, "reachLogin();");
    keeps(`const x = a / b; /* c */ reachLogin();`, "reachLogin();");
    keeps(`return /x\\/\\*/.test(s); reachLogin();`, "reachLogin();");
    drops(`// reachLogin();\nother();`, "reachLogin");
    drops(`/* reachLogin(); */ other();`, "reachLogin");
    drops(`other(); // reachLogin();`, "reachLogin");
    drops(`/**\n * reachLogin();\n */\nother();`, "reachLogin");
    assertEquals(withoutComments("a\n/* x\ny */\nb").split("\n").length, 4);
    keeps(`const s = "// reachLogin();";`, "reachLogin");
    for (
      const broken of [
        "/* never closed",
        `const s = "never closed`,
        "const t = `never closed",
        "const t = `${ never closed",
        "const r = /never closed",
      ]
    ) {
      let threw = false;
      try {
        withoutComments(broken);
      } catch (error) {
        threw = String(error).includes("cannot scan source");
      }
      assert(threw, `${broken} was accepted`);
    }
  },
);

async function* testFiles(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      yield* testFiles(path);
    } else if (SCANNED.test(entry.name)) yield path;
  }
}

/**
 * Adjacent string literals joined and `${"x"}` inlined, so ".cod" + "ex" is seen
 * as ".codex" and CODEX_${"HOME"} as CODEX_HOME.
 */
const JOINED_LITERAL_ARRAY =
  /\[\s*((?:(["'`])[^"'`$\\]*\2\s*,\s*)*(["'`])[^"'`$\\]*\3)\s*,?\s*\]\s*\.\s*join\(\s*(?:(["'`])([^"'`$\\]*)\4)?\s*\)/g;

function joinLiteralArray(
  _match: string,
  items: string,
  _a: string,
  _b: string,
  _quote: string | undefined,
  separator: string | undefined,
): string {
  const parts = [...items.matchAll(/(["'`])([^"'`$\\]*)\1/g)].map((m) => m[2]);
  return `"${parts.join(separator ?? ",")}"`;
}

export function withLiteralsJoined(source: string): string {
  return source
    .replace(JOINED_LITERAL_ARRAY, joinLiteralArray)
    .replace(/\$\{\s*(["'])([^"'`$\\]*)\1\s*\}/g, "$2")
    .replace(/(["'`])\s*\+\s*\1/g, "");
}

type Reason = "path" | "variable" | "environment" | "cli";

/** Test or worker code that can start the Codex harness from configuration. */
const ENABLES_CODEX_HARNESS =
  /\b(?:createCodexHarnessExecutor|readWorkerConfig|loadWorkerConfig|BAKERY_CODEX_HARNESS|BAKERY_CODING_HARNESS)\b/;

/** Naming the Codex harness specifically, as opposed to reading worker config in general. */
const NAMES_CODEX_HARNESS =
  /\b(?:createCodexHarnessExecutor|BAKERY_CODEX_HARNESS|BAKERY_CODING_HARNESS)\b/;

/** Running the worker's own main(), which reads HOME for itself. */
const RUNS_WORKER_MAIN = /\bworker\/src\/main\.ts\b|\brun-worker\.sh\b/;

const LAUNCHERS = [
  "Deno\\.Command",
  "commandOutput",
  "runCommand",
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "promisify\\(\\s*(?:exec|execFile)\\s*\\)",
];

const PROMISIFIED_ALIAS = /\b(\w+)\s*=\s*promisify\(\s*(?:exec|execFile)\s*\)/g;

const CODEX_PROGRAM =
  /(?:codexExecutablePath\s*\(\s*\)|harnessExecutablePath\s*\(\s*["'`]codex["'`]\s*\)|["'`](?:[^"'`]*\/)?codex(?=["'`\s]))/;

const CODEX_SHELL_LINE = /\bcodex\s+(?:exec|login|resume|mcp|app)\b/;

const CODEX_PROGRAM_BINDING = new RegExp(
  `\\b(?:const|let|var)\\s+([\\w$]+)\\s*(?::[^=]+)?=\\s*${CODEX_PROGRAM.source}`,
  "g",
);

function runsCodexCli(text: string): boolean {
  const aliases = [...text.matchAll(PROMISIFIED_ALIAS)].map((match) =>
    match[1]!
  );
  const programNames = [...text.matchAll(CODEX_PROGRAM_BINDING)].map((
    match,
  ) => `\\b${match[1]!.replace("$", "\\$")}(?![\\w$])`);
  const program = [CODEX_PROGRAM.source, ...programNames].join("|");
  const launch = new RegExp(
    `\\b(?:${[...LAUNCHERS, ...aliases].join("|")})\\(\\s*(?:${program})`,
  );
  return launch.test(text) || CODEX_SHELL_LINE.test(text);
}

const HOME_DIRECTORY_CALL = /\b(?:homedir|userInfo)\s*\(/;

const HOME_DIRECTORY_IMPORT =
  /\b(?:import|export)\s*(?:type\s+)?\{[^}]*\b(?:homedir|userInfo)\b[^}]*\}\s*from\s*["'`](?:node:)?os["'`]|\brequire\s*\(\s*["'`](?:node:)?os["'`]\s*\)\s*\.\s*(?:homedir|userInfo)\b/;

const PROCESS_GLOBAL_IMPORT =
  /\bimport\s+process\s+from\s*(["'])node:process\1\s*;/g;

const PROCESS_MEMBERS_OUTSIDE_ENVIRONMENT = new Set([
  "argv",
  "cwd",
  "execPath",
  "exit",
  "exitCode",
  "getuid",
  "on",
  "once",
  "pid",
  "platform",
  "stderr",
  "stdin",
  "stdout",
  "version",
  "versions",
]);

const PROCESS_MODULE_SPECIFIER =
  /(?:\bfrom|\bimport|\brequire)\s*\(?\s*(["'`])(?:node:)?process\1/;

const PROCESS_NAMED_BY_STRING = /\[\s*(["'`])process\1\s*\]/;

const PROCESS_TOKEN = /(?<![\w$])process(?![\w$])/g;

const DENO_ENV_TOKEN =
  /(?<![\w$])Deno\s*(?:\?\.\s*|\.\s*)env(?![\w$])|(?<![\w$])Deno\s*(?:\?\.\s*)?\[/g;

const PLAIN_PROCESS_READ =
  /^process\.env(?:\.([A-Za-z0-9_]+)(?![\w$])|\[(["'])([A-Za-z0-9_]+)\2\])/;

const PROCESS_MEMBER = /^process\.([A-Za-z]+)(?![\w$])(?!\s*=[^=])/;

const PLAIN_DENO_READ = /^Deno\.env\.get\((["'])([A-Za-z0-9_]+)\1\)/;

function precededByDot(code: string, at: number): boolean {
  let j = at - 1;
  while (j >= 0 && /\s/.test(code[j]!)) j--;
  return j >= 0 && code[j] === ".";
}

function isPlainNamedRead(
  text: string,
  code: string,
  at: number,
  plain: RegExp,
): boolean {
  if (precededByDot(code, at)) return false;
  const read = text.slice(at).match(plain);
  if (read === null) return false;
  const name = read.at(-1) ?? read[1]!;
  return name !== "HOME";
}

function isProcessMemberOutsideEnvironment(
  text: string,
  code: string,
  at: number,
): boolean {
  if (precededByDot(code, at)) return false;
  const member = text.slice(at).match(PROCESS_MEMBER);
  if (member === null || !PROCESS_MEMBERS_OUTSIDE_ENVIRONMENT.has(member[1]!)) {
    return false;
  }
  return !chainsAfterCall(code, at + member[0].length);
}

function skipSpace(code: string, at: number): number {
  let j = at;
  while (j < code.length && /\s/.test(code[j]!)) j++;
  return j;
}

function chainsAfterCall(code: string, afterMember: number): boolean {
  let j = skipSpace(code, afterMember);
  if (code[j] !== "(") return false;
  let depth = 0;
  for (; j < code.length; j++) {
    if (code[j] === "(") depth++;
    else if (code[j] === ")" && --depth === 0) break;
  }
  if (depth !== 0) return true;
  j = skipSpace(code, j + 1);
  return code[j] === "." || code[j] === "[" ||
    (code[j] === "?" && code[j + 1] === ".");
}

function readsEnvironment(source: string): boolean {
  const text = source.replace(
    PROCESS_GLOBAL_IMPORT,
    (statement) => " ".repeat(statement.length),
  );
  if (HOME_DIRECTORY_CALL.test(text) || HOME_DIRECTORY_IMPORT.test(text)) {
    return true;
  }
  if (
    PROCESS_MODULE_SPECIFIER.test(text) || PROCESS_NAMED_BY_STRING.test(text)
  ) {
    return true;
  }
  let code: string;
  try {
    code = withoutComments(text, true);
  } catch {
    return true;
  }
  for (const token of code.matchAll(PROCESS_TOKEN)) {
    if (
      !isPlainNamedRead(text, code, token.index, PLAIN_PROCESS_READ) &&
      !isProcessMemberOutsideEnvironment(text, code, token.index)
    ) {
      return true;
    }
  }
  for (const token of code.matchAll(DENO_ENV_TOKEN)) {
    if (!isPlainNamedRead(text, code, token.index, PLAIN_DENO_READ)) {
      return true;
    }
  }
  return false;
}

const CHILD_ENVIRONMENT_SPREADS: Record<string, string> = {
  "tests/helpers/command-output.ts":
    "...options.clearEnv ? {} : process.env as Record<string, string>,",
};

function withoutChildEnvironmentSpread(path: string, source: string): string {
  const spread = CHILD_ENVIRONMENT_SPREADS[path];
  return spread === undefined ? source : source.replaceAll(spread, "");
}

/**
 * Every way a test can reach the operator's own Codex login that a source scan
 * can see:
 * - `path`: the literal path segment `.codex` (any spelling that ends up as one
 *   string once adjacent literals are joined), or the removed resolver;
 * - `variable`: a mention of CODEX_HOME or BAKERY_CODEX_AUTH_SOURCE_DIR, which
 *   the worker falls back through before `$HOME/.codex`;
 * - `environment`: a file that can start the Codex harness from configuration
 *   AND reads HOME or the whole process environment (in the file or in a module
 *   it imports), or runs the worker's own main(), without going through
 *   `dedicatedCodexTestAuthSource()`. That is what lets worker code resolve
 *   `$HOME/.codex` for itself; reading HOME on its own is not it;
 * - `cli`: running the Codex CLI itself, without going through the door.
 */
export function operatorLoginReasons(
  source: string,
  importsReadEnvironment = false,
): Reason[] {
  const text = withLiteralsJoined(source);
  const found = new Set<Reason>();
  if (/["'`/]\.codex(?:["'`/]|\b)/.test(text)) found.add("path");
  if (/\boperatorCodexAuthSource\b/.test(text)) found.add("path");
  if (/\b(?:CODEX_HOME|BAKERY_CODEX_AUTH_SOURCE_DIR)\b/.test(text)) {
    found.add("variable");
  }
  const door = /\bdedicatedCodexTestAuthSource\s*\(/.test(text);
  if (
    !door && ENABLES_CODEX_HARNESS.test(text) &&
    (readsEnvironment(text) || importsReadEnvironment)
  ) found.add("environment");
  if (!door && NAMES_CODEX_HARNESS.test(text) && RUNS_WORKER_MAIN.test(text)) {
    found.add("environment");
  }
  if (!door && runsCodexCli(text)) found.add("cli");
  return [...found];
}

const DYNAMIC_IMPORT_OF_COMPUTED_PATH =
  /\bimport\s*\(\s*(?!(["'`])[^"'`$]*\1\s*[,)])/;

/**
 * Whether a file imports (relatively, at any depth, test modules
 * only) a module that reads HOME or the whole process environment. This is the helper-file split:
 * one file reads the environment, the test imports it into the harness. A
 * module that cannot be scanned counts as reading it.
 */
export function importsReadingEnvironment(
  fromPath: string,
  source: string,
  readFile: (repoRelativePath: string) => string | undefined,
  seen: Set<string> = new Set(),
): boolean {
  if (DYNAMIC_IMPORT_OF_COMPUTED_PATH.test(source)) return true;
  const specifiers =
    /\b(?:import|export)\b[^;]*?\bfrom\s*["'`](\.{1,2}\/[^"'`]+)["'`]|\bimport\(\s*["'`](\.{1,2}\/[^"'`]+)["'`]\s*\)/g;
  for (const match of source.matchAll(specifiers)) {
    const target = posix.normalize(
      posix.join(posix.dirname(fromPath), match[1] ?? match[2]!),
    );
    // Production code reads the environment as a matter of course (every worker
    // test imports it); the split worth catching is a TEST helper that does.
    if (!target.startsWith("tests/") || seen.has(target)) continue;
    seen.add(target);
    const raw = readFile(target);
    if (raw === undefined) continue;
    let imported: string;
    try {
      imported = withoutChildEnvironmentSpread(target, withoutComments(raw));
    } catch {
      return true;
    }
    if (readsEnvironment(withLiteralsJoined(imported))) return true;
    if (
      importsReadingEnvironment(target, imported, readFile, seen)
    ) {
      return true;
    }
  }
  return false;
}

// The only places allowed to name it at all, and why.
const ALLOWED: Record<string, string> = {
  "tests/helpers/codex-harness.ts":
    "the one door: it names these only to refuse them as an opt-in",
  "tests/provider/real-cli-conformance_test.ts":
    "has its own explicit opt-in, BAKERY_PROVIDER_REAL_CLI, checked by realHarnessGate",
  "tests/rails/codex-test-credentials_test.ts": "this rail names the patterns",
  "tests/unit/codex-test-credential-gate_test.ts":
    "builds sentinel homes in temporary directories to prove the gate refuses them",
};

// Files that name `.codex` as a path inside a home directory they invent. Each
// says why that is not the operator's.
const MAY_NAME_PATH: Record<string, string> = {
  "tests/helpers/isolated-lane-home.ts":
    "asserts that no .codex exists in the isolated lane HOME; it only checks for absence and reads nothing from it",
  "tests/rails/lane-home-isolation_test.ts":
    "plants .codex/auth.json in a temporary sentinel home to prove the real lane runner starts the lane without it",
  "tests/unit/lane-isolated-environment_test.ts":
    "plants .codex/auth.json in a temporary sentinel home to prove a child in the isolated lane environment cannot see it",
  "tests/provider/harness-credential-isolation_test.ts":
    "plants .codex/auth.json in a temporary home it builds, to prove the harness never copies it",
  "tests/unit/worker-codex-harness-config_test.ts":
    "resolves paths from literal environment maps with fake directories like /home/bakery; touches no real environment",
  "tests/unit/worker-codex-harness_test.ts":
    "builds a temporary 'operator home' with a .codex in it and proves the Codex child never sees it",
  "tests/unit/worker-account-folders-per-placement_test.ts":
    "names /home/someone/.codex, an invented default home, to prove placement jobs never read or log it out",
};

// Files that mention the two login variables without reading the operator's
// environment for them. Each says what it does with them.
const MAY_NAME_VARIABLES: Record<string, string> = {
  "tests/rails/verify-backend-command_test.ts":
    "passes CODEX_HOME and CLAUDE_CONFIG_DIR with made-up paths and a stubbed file check to the credential detector; it never reads the environment or a login",
  "tests/helpers/isolated-lane-home.ts":
    "asserts CODEX_HOME and BAKERY_CODEX_AUTH_SOURCE_DIR are unset in the lane; it never reads a login through them",
  "tests/rails/lane-home-isolation_test.ts":
    "sets CODEX_HOME and BAKERY_CODEX_AUTH_SOURCE_DIR to a temporary sentinel home in the environment it gives the lane runner, to prove the lane drops them",
  "tests/unit/lane-isolated-environment_test.ts":
    "puts CODEX_HOME and BAKERY_CODEX_AUTH_SOURCE_DIR into a sentinel environment and asserts the isolated environment omits them",
  "tests/e2e/implement-independent-review-and-bounded-repair-loops.child.ts":
    "sets BAKERY_CODEX_AUTH_SOURCE_DIR to ${scratch}/codex-auth, a directory it creates",
  "tests/e2e/run-deterministic-checks-bound-to-candidate-and-metadata.child.ts":
    "sets BAKERY_CODEX_AUTH_SOURCE_DIR to ${scratch}/codex-auth, a directory it creates",
  "tests/e2e/prove-full-headless-factory-delivery-and-recovery-from-a-fresh-checkout.child.ts":
    "sets BAKERY_CODEX_AUTH_SOURCE_DIR to ${harnessDir}/codex-auth, a directory it creates, for the stand-in review worker",
  "tests/helpers/deterministic-checks/runner-cases.ts":
    "sets BAKERY_CODEX_AUTH_SOURCE_DIR to syntheticAuthSource(), a generated stand-in",
  "tests/helpers/harness-conformance.ts":
    "names CODEX_HOME as the variable the harness sets for its child, and probes inside the child's own home",
  "tests/provider/harness-credential-isolation_test.ts":
    "lists the variable names a harness must scrub from a child's environment",
  "tests/unit/worker-account-folders-per-placement_test.ts":
    "sets CODEX_HOME to a temporary placement folder it creates and asserts the harness child gets that folder",
  "tests/security/run-one-real-bounded-codex-harness-through-the-worker_test.ts":
    "reads CODEX_HOME from the environment a child process reported, and asks the door whether it is the login",
  "tests/unit/worker-codex-harness-config_test.ts":
    "feeds literal environment maps to readWorkerConfig; touches no real environment",
  "tests/unit/worker-codex-harness_test.ts":
    "asserts what CODEX_HOME the fake Codex child received",
  "tests/helpers/fake-sign-in-login.ts":
    "sets CODEX_HOME to a temporary folder it creates for a stand-in login program that node runs; it never reads the operator's environment or login",
  "tests/unit/worker-remote-sign-in_test.ts":
    "passes a made-up CODEX_HOME to the sign-in environment builder and asserts which names the child gets; it never reads a login",
};

// Files that start the harness from configuration and read HOME. Each says what for.
const MAY_READ_ENVIRONMENT: Record<string, string> = {
  "tests/unit/worker-codex-harness_test.ts":
    "points HOME at a temporary 'operator home' for the test and restores it; the real HOME is never used",
  "tests/unit/stdio-mcp-launch-policy_test.ts":
    "saves, sets and restores only the named variables the case passes it; it never reads HOME or copies the environment",
  "tests/unit/worker-config_test.ts":
    "saves, sets and restores only the named variables the case passes it; it never reads HOME or copies the environment",
  "tests/unit/rpi-design-host-capability_test.ts":
    "saves, sets and restores only the named variables the case passes it; it never reads HOME or copies the environment",
  "tests/helpers/deterministic-checks/runner-cases.ts":
    "runs the worker's main() with the harness enabled, but sets BAKERY_CODEX_AUTH_SOURCE_DIR to syntheticAuthSource(), so main() never falls back to $HOME/.codex",
  "tests/e2e/implement-independent-review-and-bounded-repair-loops.child.ts":
    "the stack helpers it imports pass HOME to the processes they start, but it sets BAKERY_CODEX_AUTH_SOURCE_DIR to ${scratch}/codex-auth, a directory it creates",
  "tests/e2e/run-deterministic-checks-bound-to-candidate-and-metadata.child.ts":
    "the stack helpers it imports pass HOME to the processes they start, but it sets BAKERY_CODEX_AUTH_SOURCE_DIR to ${scratch}/codex-auth, a directory it creates",
  "tests/e2e/prove-full-headless-factory-delivery-and-recovery-from-a-fresh-checkout.child.ts":
    "the stack helpers it imports pass HOME to the processes they start, but it sets BAKERY_CODEX_AUTH_SOURCE_DIR to ${harnessDir}/codex-auth, a directory it creates",
};

// Files that run the Codex CLI themselves, or that the pattern takes for it.
const MAY_RUN_CLI: Record<string, string> = {
  "tests/unit/machine-agents_test.ts":
    "checks the login line the UI tells a person to type; it holds the text and never runs it",
  "tests/unit/lane-isolated-environment_test.ts":
    "spawns node and git, never a codex binary, in a sentinel environment; the pattern matches because the file also names the sentinel's .codex",
};

const ALLOW_BY_REASON: Record<Reason, Record<string, string>> = {
  path: MAY_NAME_PATH,
  variable: MAY_NAME_VARIABLES,
  environment: MAY_READ_ENVIRONMENT,
  cli: MAY_RUN_CLI,
};

/**
 * What is wrong with one file's raw source. A file the comment scanner cannot
 * read to the end is reported, never skipped: a scan that quietly passes what
 * it could not read proves nothing.
 */
export function offendersOfSource(
  relative: string,
  raw: string,
  readFile?: (repoRelativePath: string) => string | undefined,
): string[] {
  let source: string;
  try {
    source = withoutComments(raw);
  } catch (error) {
    return [`${relative}: ${error instanceof Error ? error.message : error}`];
  }
  // Only a file that can start the harness needs its imports followed.
  const joined = withLiteralsJoined(source);
  const imports = readFile !== undefined &&
      ENABLES_CODEX_HARNESS.test(joined) &&
      !/\bdedicatedCodexTestAuthSource\s*\(/.test(joined)
    ? importsReadingEnvironment(relative, source, readFile)
    : false;
  return offendersOf(relative, source, imports);
}

function offendersOf(
  relative: string,
  source: string,
  importsReadEnvironment: boolean,
): string[] {
  return operatorLoginReasons(source, importsReadEnvironment)
    .filter((reason) => !Object.hasOwn(ALLOW_BY_REASON[reason], relative))
    .map((reason) => `${relative}: ${reason}`);
}

nodeTest(
  "the patterns see every way QA found to reach the login, and nothing harmless",
  () => {
    const shapes: [string, string][] = [
      ["join with a HOME variable", 'join(home, ".codex")'],
      ["join with HOME read inline", 'join(Deno.env.get("HOME")!, ".codex")'],
      ["a template with another variable name", "`${h}/.codex`"],
      ["HOME plus a slash path", 'HOME + "/.codex"'],
      ["a name split across literals", '".cod" + "ex"'],
      ["a split single-quoted name", "'.co' + 'dex'"],
      [
        "the whole environment, then CODEX_HOME",
        "Deno.env.toObject().CODEX_HOME",
      ],
      ["Node's environment", "process.env.CODEX_HOME"],
      ["the home directory function", 'join(homedir(), ".codex")'],
      ["resolve with a HOME variable", 'resolve(HOME, ".codex")'],
      ["a tilde path", '"~/.codex"'],
      [
        "the old auth-source variable",
        "Deno.env.get('BAKERY_CODEX_AUTH_SOURCE_DIR')",
      ],
      ["CODEX_HOME read directly", 'Deno.env.get("CODEX_HOME")'],
      [
        "the account's home directory handed to the harness",
        "createCodexHarnessExecutor({ authSourceDir: os.userInfo().homedir })",
      ],
      [
        "worker config built from the whole environment",
        "readWorkerConfig(Deno.env.toObject())",
      ],
      [
        "worker config built from process.env",
        "loadWorkerConfig(process.env)",
      ],
      [
        "the harness enabled with HOME read",
        'env: { BAKERY_CODEX_HARNESS: "1", HOME: Deno.env.get("HOME") }',
      ],
      ["the removed resolver", "operatorCodexAuthSource()"],
      [
        "running the CLI as a command",
        'new Deno.Command("codex", { args: ["exec", "--json"] })',
      ],
      [
        "running the CLI through its path helper",
        "new Deno.Command(codexExecutablePath(), { args: [] })",
      ],
      [
        "running the CLI through the generic helper",
        'new Deno.Command(harnessExecutablePath("codex"), { args: [] })',
      ],
      [
        "running the CLI through node:child_process",
        'spawn("codex", ["exec", "--json"])',
      ],
      [
        "running the CLI through the test command helper",
        'await commandOutput("codex", { args: ["exec", "--json"] })',
      ],
      [
        "running the CLI through the script command helper",
        'await runCommand("codex", ["exec", "--json"])',
      ],
      [
        "running the CLI through its path helper with node:child_process",
        "execFileSync(codexExecutablePath(), [])",
      ],
      [
        "running the CLI through a promisified launcher",
        'await promisify(execFile)("codex", ["--full-auto"])',
      ],
      [
        "running the CLI path helper through a promisified launcher",
        'await promisify(execFile)(codexExecutablePath(), ["--full-auto"])',
      ],
      [
        "running the CLI under a promisified name",
        'const run = promisify(execFile);\nawait run("codex", ["--full-auto"])',
      ],
      ["running the CLI through execSync", 'execSync("codex")'],
      ["running the CLI through exec", "exec(codexExecutablePath(), done)"],
      ["a shell string given to exec", 'execSync("codex --full-auto")'],
      [
        "running the CLI from a shell line",
        'new Deno.Command("sh", { args: ["-c", "codex exec --json prompt"] })',
      ],
      [
        "enabling the harness and running the worker's main()",
        'import { main } from "../../apps/worker/src/main.ts";\nDeno.env.set("BAKERY_CODING_HARNESS", "codex");\nawait main();',
      ],
      [
        "a subprocess of the worker's main with the harness enabled",
        'new Deno.Command(Deno.execPath(), { args: ["run", "apps/worker/src/main.ts"], env: { BAKERY_CODEX_HARNESS: "1" } })',
      ],
      [
        "a variable name built from a template",
        'Deno.env.get(`CODEX_${"HOME"}`)',
      ],
      [
        "a variable name built by concatenation",
        'Deno.env.get("CODEX_" + "HOME")',
      ],
      [
        "the CLI name held in a variable",
        'const cmd = "codex";\nnew Deno.Command(cmd, { args: ["exec"] })',
      ],
      [
        "the CLI path helper held in a variable",
        "const exe = codexExecutablePath();\nspawn(exe, [])",
      ],
      [
        "the CLI through a node:child_process namespace",
        'import * as childProcess from "node:child_process";\nchildProcess.spawn("codex", ["exec"])',
      ],
      [
        "a harness variable name built with join",
        'Deno.env.set(["BAKERY", "CODEX", "HARNESS"].join("_"), "1")',
      ],
      [
        "CODEX_HOME built with join",
        'Deno.env.get(["CODEX", "HOME"].join("_"))',
      ],
      [
        "the worker's launcher script with the harness enabled",
        'new Deno.Command("apps/worker/scripts/run-worker.sh", { env: { BAKERY_CODEX_HARNESS: "1" } })',
      ],
    ];
    for (const [name, code] of shapes) {
      assert(
        operatorLoginReasons(withoutComments(code)).length > 0,
        `not seen: ${name}: ${code}`,
      );
    }
    for (const [, code] of shapes) {
      const commented = code.split("\n").map((line) => `// ${line}`).join("\n");
      assertEquals(operatorLoginReasons(withoutComments(commented)), []);
    }
    for (
      const harmless of [
        "const config = { codexHarness: { repository: dir } };",
        "assertEquals(plain.codexHarness, undefined);",
        'const harness = "codex"; const exe = codexExecutablePath();',
        "const homeless = 1; const dotted = x.codex.y;",
        'join(scratch, ".git")',
        "const note = `home is ${dir}`;",
        'new Deno.Command("git", { args: ["status"] })',
        'spawnSync("git", ["status"])',
        'const run = promisify(execFile);\nawait run("git", ["status"])',
        'execSync("git status")',
        'new Deno.Command(Deno.execPath(), { args: ["run", "scripts/run-tests.ts"] })',
        'const title = "the harness runs a fake binary";',
        'const worker = await import("../../apps/worker/src/client.ts");',
      ]
    ) {
      assertEquals(
        operatorLoginReasons(withoutComments(harmless)),
        [],
        harmless,
      );
    }
  },
);

nodeTest(
  "a helper that reads the environment, imported into a harness-enabling test, is seen",
  () => {
    const files: Record<string, string> = {
      "tests/helpers/env.ts": 'export const home = Deno.env.get("HOME");',
      "tests/helpers/deep.ts":
        'import { home } from "./env.ts";\nexport { home };',
      "tests/helpers/clean.ts": "export const dir = '/tmp/x';",
      "tests/helpers/l2.ts": 'export * from "./deep.ts";',
      "tests/helpers/l3.ts": 'export * from "./l2.ts";',
      "tests/helpers/l4.ts": 'export * from "./l3.ts";',
      "tests/helpers/l5.ts": 'export * from "./l4.ts";',
      "tests/helpers/broken.ts": 'export const s = "never closed',
      "tests/helpers/whole.ts": "export const e = { ...process.env };",
      "tests/helpers/node-home.ts": "export const h = process.env.HOME;",
      "tests/helpers/indexed-home.ts": 'export const h = process.env["HOME"];',
      "tests/helpers/backtick-home.ts": "export const h = process.env[`HOME`];",
      "tests/helpers/split-template-home.ts":
        'export const h = process.env[`HO${"ME"}`];',
      "tests/helpers/prefixed-template.ts":
        "export const x = process.env[`BAKERY_${name}_PATH`];",
      "tests/helpers/template-home.ts":
        "export const h = process.env[`${'HOME'}`];",
      "tests/helpers/named.ts":
        'export const p = process.env.PATH ?? process.env["BAKERY_X"];',
      "tests/helpers/command-output.ts":
        "export const run = (options) => ({ env: {\n        ...options.clearEnv ? {} : process.env as Record<string, string>,\n      } });",
      "tests/helpers/launcher-reading-home.ts":
        "export const run = (options) => ({ env: {\n        ...options.clearEnv ? {} : process.env as Record<string, string>,\n      } });\nexport const h = process.env.HOME;",
      "tests/helpers/home-and-launcher.ts":
        'import { run } from "./command-output.ts";\nexport const h = process.env.HOME;',
    };
    const read = (path: string) => files[path];
    const test = (imports: string) =>
      importsReadingEnvironment(
        "tests/unit/some_test.ts",
        withoutComments(imports),
        read,
      );
    assert(test('import { home } from "../helpers/env.ts";'), "direct import");
    assert(test('import { home } from "../helpers/deep.ts";'), "two levels");
    assert(test('import { home } from "../helpers/l5.ts";'), "six levels");
    assert(test('export * from "../helpers/env.ts";'), "re-export");
    assert(
      test('const m = await import("../helpers/env.ts");'),
      "dynamic import",
    );
    assert(test('import x from "../helpers/broken.ts";'), "unscannable counts");
    assert(
      test("const m = await import(`../helpers/${name}.ts`);"),
      "a dynamic import of a computed path counts",
    );
    assert(
      test("const m = await import(helperPath);"),
      "a dynamic import of a variable counts",
    );
    assert(test('import { e } from "../helpers/whole.ts";'), "whole env");
    assert(test('import { h } from "../helpers/node-home.ts";'), "env.HOME");
    assert(test('import { h } from "../helpers/indexed-home.ts";'), "[HOME]");
    assert(
      test('import { h } from "../helpers/backtick-home.ts";'),
      "[`HOME`]",
    );
    assert(
      test('import { h } from "../helpers/template-home.ts";'),
      "a template literal key",
    );
    assert(
      test('import { h } from "../helpers/split-template-home.ts";'),
      "a template that spells HOME in parts",
    );
    assert(
      test('import { x } from "../helpers/prefixed-template.ts";'),
      "a template key, even one that cannot spell HOME",
    );
    assert(
      test('import { h } from "../helpers/launcher-reading-home.ts";'),
      "a HOME read added to the launcher",
    );
    assert(
      !test('import { p } from "../helpers/named.ts";'),
      "a named variable other than HOME",
    );
    assert(
      !test('import { commandOutput } from "../helpers/command-output.ts";'),
      "the child-process launcher",
    );
    assert(
      test('import { h } from "../helpers/home-and-launcher.ts";'),
      "a real HOME read beside the launcher",
    );
    assert(!test('import { dir } from "../helpers/clean.ts";'), "clean helper");
    assert(
      !test('import { a } from "@std/assert";'),
      "a package is not followed",
    );
    assert(
      !test('import { z } from "../helpers/missing.ts";'),
      "a missing file",
    );
    const enabling =
      'import { home } from "../helpers/env.ts";\nreadWorkerConfig({ BAKERY_CODEX_HARNESS: "1", HOME: home });';
    assertEquals(
      offendersOfSource("tests/unit/some_test.ts", enabling, read),
      ["tests/unit/some_test.ts: environment"],
    );
    assertEquals(
      offendersOfSource(
        "tests/unit/some_test.ts",
        'import { home } from "../helpers/env.ts";\nconst x = home;',
        read,
      ),
      [],
    );
    assertEquals(
      offendersOfSource(
        "tests/unit/some_test.ts",
        enabling + "\ndedicatedCodexTestAuthSource();",
        read,
      ),
      [],
    );
  },
);

nodeTest(
  "every reference to process or the process module is a read except a plain named non-HOME env read",
  () => {
    const enabled = (code: string) =>
      operatorLoginReasons(
        withoutComments(`readWorkerConfig({});\n${code}`),
      ).includes("environment");
    for (
      const read of [
        'process.env["HO"+"ME"]',
        'process.env["\\u0048OME"]',
        "process.env[`\\u0048OME`]",
        "process.env[String.raw`HOME`]",
        'process["env"].HOME',
        "process['env']['HOME']",
        "process?.env.HOME",
        'import { env } from "node:process";\nenv.HOME;',
        'import { env as e } from "process";\ne["HOME"];',
        'import proc from "node:process";\nproc.env.HOME;',
        'import * as proc from "node:process";\nconst all = proc.env;',
        "const { env } = process;\nenv.HOME;",
        "const { env: e } = process;\nconst all = { ...e };",
        "const { HOME } = process.env;",
        "process.env.HOME",
        'process.env["HOME"]',
        "process.env[`HOME`]",
        'process.env[`HO${"ME"}`]',
        "process.env[`${'HOME'}`]",
        "process.env[`BAKERY_${name}_PATH`]",
        "process.env[name]",
        "process.env['BAKERY_' + name]",
        'process.env["BAKERY_X" ]?.trim() ?? process.env',
        "{ ...process.env }",
        "Object.keys(process.env)",
        "loadWorkerConfig(process.env)",
        'Deno.env.get("HOME")',
        "Deno.env.toObject()",
        "homedir()",
        "os.userInfo().homedir",
        "globalThis.process.env.HOME",
        'globalThis["process"].env.HOME',
        "globalThis.process.env.PATH",
        "const p = process;\np.env.HOME;",
        "(p => p.env.HOME)(process)",
        "Reflect.get(process, 'env').HOME",
        "require('process').env.HOME",
        "with (process) { env.HOME }",
        'const m = await import("node:process");',
        "const { env: { HOME } } = process;",
        "const { env = {} } = process;",
        'import * as p from "node:process";',
        'import { default as pr } from "node:process";',
        'export { env } from "node:process";',
        'import { env } from "node:process";\nenv.PATH;',
        "const { env } = process;\nenv['PATH'];",
        "Deno.env.get(name)",
        "const e = Deno.env;",
        'Deno["env"].get("PATH")',
        'import { homedir as h } from "node:os";',
        'import pr from "node:process";\npr.cwd();',
        "process.execPath = home;",
        "process.cwdx",
        'import { userInfo } from "os";',
        'process.on("x", () => {}).env.HOME',
        'process.once("y", f)["env"]',
        'process.on("x", f)?.env',
        'process.once("y", f) .env.PATH',
      ]
    ) assert(enabled(read), `not seen: ${read}`);
    for (
      const named of [
        "process.env.PATH",
        'process.env["BAKERY_X"]',
        "process.env['BAKERY_X']",
        "process.env.HOMEDIR_OVERRIDE",
        'Deno.env.get("PATH")',
        "Deno.env.get('BAKERY_X')",
        'import { stat } from "node:fs";\nconst env = 1;',
        'const title = "the process exits";',
        'import process from "node:process";\nprocess.cwd();',
        "spawnSync(process.execPath, [process.argv[2]]);",
        'import pr from "node:process";\npr.cwd();'.length
          ? "process.exit(1);"
          : "",
        "const p = myprocess.env.HOME;",
      ]
    ) assert(!enabled(named), `flagged: ${named}`);
  },
);

const RESOLVE_HOOKS = new URL(
  "scripts/node-test/resolve-hooks.mjs",
  `file://${REPO}`,
).href;

function hookedEvalArgs(source: string): string[] {
  return [
    "--experimental-transform-types",
    "--no-warnings",
    "--import",
    `data:text/javascript,import{register}from"node:module";register(${
      JSON.stringify(RESOLVE_HOOKS)
    });`,
    "--input-type=module-typescript",
    "--eval",
    source,
  ];
}

function permittedToRead(paths: readonly string[]): string[] {
  return [
    "--permission",
    "--allow-worker",
    ...paths.map((path) => `--allow-fs-read=${path}`),
  ];
}

async function runChild(
  readablePaths: readonly string[],
  code: string,
): Promise<
  { readonly success: boolean; readonly out: string; readonly err: string }
> {
  const output = await commandOutput(process.execPath, {
    args: [...permittedToRead(readablePaths), ...hookedEvalArgs(code)],
  });
  return {
    success: output.success,
    out: new TextDecoder().decode(output.stdout).trim(),
    err: new TextDecoder().decode(output.stderr),
  };
}

const ACCOUNT_HOME_SCRIPT = `import { accountHomeDirectory } from ${
  JSON.stringify(
    new URL("tests/helpers/codex-harness.ts", `file://${REPO}`).href,
  )
};\nconsole.log(JSON.stringify(accountHomeDirectory() ?? null));`;

nodeTest(
  "the account home is the one the account database gives this uid (#257)",
  async () => {
    const uid = process.getuid?.() ?? null;
    assert(uid !== null, "no uid on this platform");
    const entry = new TextDecoder().decode(
      (await commandOutput("getent", {
        args: ["passwd", String(uid)],
      })).stdout,
    ).trim();
    const expected = entry.split(":")[5];
    assert(
      typeof expected === "string" && expected.startsWith("/"),
      `getent gave no home for uid ${uid}: ${entry}`,
    );
    const result = await runChild([REPO, "/etc/passwd"], ACCOUNT_HOME_SCRIPT);
    assert(result.success, result.err);
    assertEquals(JSON.parse(result.out), expected);
  },
);

nodeTest(
  "without a read of /etc/passwd, the account home is unknown and the gate refuses",
  async () => {
    const result = await runChild([REPO], ACCOUNT_HOME_SCRIPT);
    assert(result.success, result.err);
    assertEquals(JSON.parse(result.out), null);
  },
);

nodeTest("a file the scanner cannot read is reported, not skipped", () => {
  for (
    const broken of [
      'const s = "never closed',
      "/* never closed",
      "const t = `never closed",
    ]
  ) {
    const found = offendersOfSource("tests/unit/some_test.ts", broken);
    assertEquals(found.length, 1, broken);
    assert(found[0]!.startsWith("tests/unit/some_test.ts: cannot scan source"));
  }
  // And a readable file with a problem is still reported as before.
  assertEquals(
    offendersOfSource("tests/unit/some_test.ts", 'join(home, ".codex")'),
    ["tests/unit/some_test.ts: path"],
  );
  assertEquals(
    offendersOfSource("tests/unit/some_test.ts", "const a = 1;"),
    [],
  );
});

nodeTest(
  "no test file reaches the operator's Codex login except the sanctioned ones",
  async () => {
    const offenders: string[] = [];
    for await (const path of testFiles(join(REPO, "tests"))) {
      const relative = path.slice(REPO.length);
      if (Object.hasOwn(ALLOWED, relative)) continue;
      offenders.push(
        ...offendersOfSource(
          relative,
          await readSourceFile(path, "utf8"),
          (target) => {
            try {
              return readFileSync(join(REPO, target), "utf8");
            } catch {
              return undefined;
            }
          },
        ),
      );
    }
    assertEquals(
      offenders,
      [],
      "A test reaches the operator's own Codex login, or reads the environment " +
        "that would let it. Use dedicatedCodexTestAuthSource() from " +
        `tests/helpers/codex-harness.ts, which requires ${CODEX_TEST_AUTH_DIR_ENV}; ` +
        "or, for a file that only passes a variable to a child it spawns, add it " +
        "to MAY_NAME_VARIABLES or MAY_READ_ENVIRONMENT with the reason.",
    );
  },
);

nodeTest("the sanctioned provider test keeps its own opt-in", async () => {
  const source = withoutComments(
    await readSourceFile(
      join(REPO, "tests/provider/real-cli-conformance_test.ts"),
      "utf8",
    ),
  );
  assert(
    /await realHarnessGate\(/.test(source),
    "real-cli-conformance_test.ts reads the operator's login and must stay behind realHarnessGate",
  );
});

nodeTest(
  "each real-Codex test file gates on the credential check and uses only the dedicated directory",
  async () => {
    for (
      const file of [
        "tests/security/run-one-real-bounded-codex-harness-through-the-worker_test.ts",
        "tests/integration/run-one-real-bounded-codex-harness-through-the-worker_test.ts",
        "tests/e2e/run-one-real-bounded-codex-harness-through-the-worker_test.ts",
      ]
    ) {
      const source = withoutComments(
        await readSourceFile(join(REPO, file), "utf8"),
      );
      assert(
        /await codexHarnessAvailable\(\)/.test(source),
        `${file}: no gate`,
      );
      assert(
        /dedicatedCodexTestAuthSource\(\)/.test(source),
        `${file}: not using the dedicated credential directory`,
      );
      assert(
        /(?:ignore|skip):\s*codexAvailability\s*!==\s*true/.test(source),
        `${file}: the cases are not skipped when the gate says no`,
      );
    }
  },
);
