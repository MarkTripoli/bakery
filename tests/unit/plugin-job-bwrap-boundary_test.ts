import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  TYPESCRIPT_HOOK_MOUNT,
  withStrippedLoader,
} from "../../apps/worker/src/plugin-job-typescript.ts";
import {
  boundaryArgs,
  withoutJit,
  BWRAP_CODE_MOUNT,
  HIDDEN_DIRS,
  refusalReason,
} from "../../apps/worker/src/plugin-job-bwrap.ts";
import {
  jobCommand,
  workerOwnedPaths,
} from "../../apps/worker/src/plugin-job-select.ts";

// #29 (QA of #932): the bubblewrap boundary is built from what the host has,
// starts a job with no inherited environment, hides the worker's own state,
// and says why it could not start. None of this needs user namespaces.

const tmpfsDirs = (args: readonly string[]) =>
  args.flatMap((arg, i) => args[i - 1] === "--tmpfs" ? [arg] : []);

Deno.test("only directories the host has are hidden: a host without /media still starts", () => {
  const present = new Set(["/run", "/home", "/root", "/mnt", "/var/tmp"]);
  const dirs = tmpfsDirs(boundaryArgs({ exists: (p) => present.has(p) }));
  assertEquals(dirs.includes("/media"), false);
  for (const dir of present) assertEquals(dirs.includes(dir), true, dir);
});

Deno.test("every default directory is hidden when it exists, and /tmp always", () => {
  const dirs = tmpfsDirs(boundaryArgs({ exists: () => true }));
  assertEquals(dirs.includes("/tmp"), true);
  for (const dir of HIDDEN_DIRS) assertEquals(dirs.includes(dir), true, dir);
});

Deno.test("the worker's state directory is hidden too, when it exists", () => {
  const args = boundaryArgs({
    hide: ["/var/lib/bakery-worker"],
    exists: () => true,
  });
  assertEquals(tmpfsDirs(args).includes("/var/lib/bakery-worker"), true);
  const gone = boundaryArgs({
    hide: ["/var/lib/bakery-worker"],
    exists: (p) => p !== "/var/lib/bakery-worker",
  });
  assertEquals(tmpfsDirs(gone).includes("/var/lib/bakery-worker"), false);
});

Deno.test("a job inherits no environment: it is cleared and only PATH and HOME are set", () => {
  const args = boundaryArgs({ exists: () => false });
  assertEquals(args.includes("--clearenv"), true);
  const set = args.flatMap((arg, i) => args[i - 1] === "--setenv" ? [arg] : []);
  assertEquals(set, ["PATH", "HOME"]);
  // The environment is cleared before the root is bound, in the one argument list.
  assertEquals(args.indexOf("--clearenv") < args.indexOf("--ro-bind"), true);
});

Deno.test("the code is mounted under /tmp, which the boundary creates itself", () => {
  assertEquals(BWRAP_CODE_MOUNT.startsWith("/tmp/"), true);
  const args = boundaryArgs({ exists: () => false });
  assertEquals(args.includes("/tmp"), true);
  assertEquals(
    jobCommand({}, "main.ts", BWRAP_CODE_MOUNT).at(-1),
    `${BWRAP_CODE_MOUNT}/main.ts`,
  );
  assertEquals(jobCommand({}, "main.ts").at(-1), "/code/main.ts");
});

Deno.test("a failure that is not a namespace refusal is not reported as one", () => {
  assertStringIncludes(
    refusalReason("bwrap: Can't mkdir /media: Read-only file system"),
    "Read-only file system",
  );
  assertStringIncludes(
    refusalReason("bwrap: setting up uid map: Permission denied"),
    "user namespaces",
  );
  assertStringIncludes(
    refusalReason(
      "bwrap: No permissions to create new namespace, Operation not permitted",
    ),
    "user namespaces",
  );
  assertStringIncludes(refusalReason(""), "said nothing");
});

Deno.test("the boundary always unshares user, pid, net, ipc and uts and drops every capability", () => {
  const args = boundaryArgs({ exists: () => false });
  for (
    const flag of [
      "--die-with-parent",
      "--new-session",
      "--unshare-user",
      "--unshare-pid",
      "--unshare-net",
      "--unshare-ipc",
      "--unshare-uts",
    ]
  ) assertEquals(args.includes(flag), true, flag);
  const drop = args.indexOf("--cap-drop");
  assertEquals(drop >= 0 && args[drop + 1] === "ALL", true);
  // The root is read-only: a job gets no writable view of the host.
  const root = args.indexOf("--ro-bind");
  assertEquals([args[root + 1], args[root + 2]], ["/", "/"]);
});

Deno.test("the production environment directory is hidden by default, where the host token and secrets key live", () => {
  assertEquals(HIDDEN_DIRS.includes("/etc/bakery" as never), true);
  const args = boundaryArgs({
    stat: (p) => p === "/etc/bakery" ? "dir" : undefined,
  });
  assertEquals(tmpfsDirs(args).includes("/etc/bakery"), true);
  // Where the host has no such directory there is nothing to hide, and no mount to fail.
  assertEquals(
    tmpfsDirs(boundaryArgs({ stat: () => undefined })).includes("/etc/bakery"),
    false,
  );
});

Deno.test("a secret file is covered by an empty file and a secret directory by an empty tmpfs", () => {
  const kinds: Record<string, "dir" | "file"> = {
    "/var/lib/bakery-worker": "dir",
    "/var/lib/bakery-worker/registration.json": "file",
  };
  const args = boundaryArgs({
    hide: Object.keys(kinds),
    stat: (path) => kinds[path],
  });
  assertEquals(tmpfsDirs(args).includes("/var/lib/bakery-worker"), true);
  const bind = args.findIndex((arg, i) =>
    arg === "--ro-bind" && args[i + 1] === "/dev/null"
  );
  assertEquals(args[bind + 2], "/var/lib/bakery-worker/registration.json");
  // The file is covered, never tmpfs'd: a tmpfs cannot be mounted over a file.
  assertEquals(
    tmpfsDirs(args).includes("/var/lib/bakery-worker/registration.json"),
    false,
  );
});

Deno.test("every path the worker keeps secrets in is handed to the boundary", () => {
  const owned = workerOwnedPaths({
    stateDir: "/var/lib/bakery-worker",
    registrationPath: "/var/lib/bakery-worker/registration.json",
    spoolPath: "/var/lib/bakery-worker/spool.jsonl",
    enrollmentTokenPath: "/run/credentials/enrollment-token",
    claudeAuthSourceDir: "/srv/claude-login",
    codexAuthSourceDir: "/srv/codex-login",
  });
  assertEquals(owned.sort(), [
    "/run/credentials/enrollment-token",
    "/srv/claude-login",
    "/srv/codex-login",
    "/var/lib/bakery-worker",
    "/var/lib/bakery-worker/registration.json",
    "/var/lib/bakery-worker/spool.jsonl",
  ]);
  // Absent settings add nothing, and a repeated path is named once.
  assertEquals(
    workerOwnedPaths({
      stateDir: "/s",
      registrationPath: "/s",
      spoolPath: "/s/spool",
    }),
    ["/s", "/s/spool"],
  );
});

Deno.test("a node job starts without the JIT, which cannot reserve memory under the data limit", () => {
  assertEquals(withoutJit(["node", "/tmp/code/main.js"]), [
    "node",
    "--jitless",
    "/tmp/code/main.js",
  ]);
  assertEquals(withoutJit(["sh", "main.sh"]), ["sh", "main.sh"]);
});
Deno.test("a TypeScript job runs its stripped entry with the loader that finds stripped imports", () => {
  assertEquals(
    withStrippedLoader([
      "node",
      "--permission",
      "--allow-fs-read=/tmp/code",
      "/tmp/code/main.ts",
    ]),
    [
      "node",
      `--allow-fs-read=${TYPESCRIPT_HOOK_MOUNT}`,
      `--import=${TYPESCRIPT_HOOK_MOUNT}/load-stripped.mjs`,
      "--permission",
      "--allow-fs-read=/tmp/code",
      "/tmp/code/main.ts.js",
    ],
  );
  assertEquals(withStrippedLoader(["node", "/tmp/code/main.cts"]), [
    "node",
    `--import=${TYPESCRIPT_HOOK_MOUNT}/load-stripped.mjs`,
    "/tmp/code/main.cts.cjs",
  ]);
  assertEquals(withStrippedLoader(["sh", "main.ts"]), ["sh", "main.ts"]);
});
