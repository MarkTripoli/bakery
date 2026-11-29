// The server runs git only through infra/server-exec/git.sh. These tests pin
// that every git command the server issues maps onto a launcher operation,
// that the launcher runs it, and that nothing else gets through: no `-c`, no
// alias, no upload-pack, no other transport, no environment.
import { assert, assertEquals, assertThrows } from "@std/assert";
import { serveGitRepositories } from "../helpers/git-http-server.ts";
import { serveRefusingGit } from "../helpers/git-refusing-server.ts";
import {
  gitLauncherArgs,
  MAX_FETCH_BLOB_OBJECTS,
  SERVER_GIT_LAUNCHER,
  UnsupportedGitInvocationError,
} from "../../apps/server/src/platform/server-exec.ts";

const decoder = new TextDecoder();

function fetchBlobs(objects: string[]) {
  return [
    "-c",
    "credential.helper=",
    "-c",
    "core.askPass=",
    "-c",
    "http.followRedirects=false",
    "-c",
    "protocol.version=2",
    "-c",
    "fetch.negotiationAlgorithm=noop",
    "fetch",
    "--no-tags",
    "--no-write-fetch-head",
    "--filter=blob:none",
    "--",
    "https://example.test/r.git",
    ...objects,
  ];
}

async function launch(
  args: string[],
  options: { env?: Record<string, string>; stdin?: string } = {},
) {
  const child = new Deno.Command(SERVER_GIT_LAUNCHER, {
    args,
    clearEnv: true,
    env: options.env ?? {},
    stdin: options.stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (options.stdin !== undefined) {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(options.stdin));
    await writer.close();
  }
  const output = await child.output();
  return { code: output.code, stdout: decoder.decode(output.stdout).trim() };
}

async function launchForErrors(args: string[]) {
  const output = await new Deno.Command(SERVER_GIT_LAUNCHER, {
    args,
    clearEnv: true,
    env: {},
    stdin: "null",
    stdout: "null",
    stderr: "piped",
  }).output();
  return { code: output.code, stderr: decoder.decode(output.stderr) };
}

async function git(cwd: string, ...args: string[]) {
  const output = await new Deno.Command("/usr/bin/git", {
    args,
    cwd,
    env: {
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.test",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.test",
    },
  }).output();
  assertEquals(output.code, 0, decoder.decode(output.stderr));
  return decoder.decode(output.stdout).trim();
}

/** A bare repository with one commit holding `f` = "hi\n". */
async function bareRepository() {
  const root = await Deno.makeTempDir({ prefix: "bakery-git-launcher-" });
  await Deno.mkdir(`${root}/w`);
  await git(`${root}/w`, "init", "-q", "-b", "main");
  await Deno.writeTextFile(`${root}/w/f`, "hi\n");
  await git(`${root}/w`, "add", "f");
  await git(`${root}/w`, "commit", "-qm", "m");
  await git(root, "clone", "-q", "--bare", "w", "r.git");
  return {
    root,
    dir: `${root}/r.git`,
    commit: await git(`${root}/w`, "rev-parse", "HEAD"),
    blob: await git(`${root}/w`, "rev-parse", "HEAD:f"),
  };
}

Deno.test("a refused ref and an unreachable server both fail the fetch, and only the refusal names the ref", async () => {
  const refusing = serveRefusingGit();
  const repo = await bareRepository();
  try {
    const missing = await launchForErrors([
      "fetch",
      repo.dir,
      refusing.url,
      "0123456789abcdef0123456789abcdef01234567",
    ]);
    assert(missing.code !== 0);
    assert(missing.stderr.includes("not our ref"));
    const closed = Deno.listen({ hostname: "127.0.0.1", port: 0 });
    const deadPort = (closed.addr as Deno.NetAddr).port;
    closed.close();
    const unreachable = await launchForErrors([
      "fetch",
      repo.dir,
      `http://127.0.0.1:${deadPort}/repository.git`,
      repo.commit,
    ]);
    assert(unreachable.code !== 0);
    assert(!unreachable.stderr.includes("not our ref"));
  } finally {
    await refusing.close();
    await Deno.remove(repo.root, { recursive: true });
  }
});

async function looseObjectCount(gitDirectory: string) {
  let count = 0;
  for await (const folder of Deno.readDir(`${gitDirectory}/objects`)) {
    if (!/^[0-9a-f]{2}$/.test(folder.name)) continue;
    for await (
      const _ of Deno.readDir(`${gitDirectory}/objects/${folder.name}`)
    ) {
      count++;
    }
  }
  return count;
}

Deno.test("a snapshot fetch leaves its objects in place: git does not repack them in the background", async () => {
  const root = await Deno.makeTempDir({ prefix: "bakery-git-maintenance-" });
  const served = serveGitRepositories(`${root}/served`, null);
  try {
    await Deno.mkdir(`${root}/w`);
    await Deno.mkdir(`${root}/served`);
    await git(`${root}/w`, "init", "-q", "-b", "main");
    for (const value of ["938", "1151", "1199"]) {
      await Deno.writeTextFile(`${root}/w/demo-${value}`, `demo ${value}\n`);
    }
    await git(`${root}/w`, "add", ".");
    await git(`${root}/w`, "commit", "-qm", "m");
    await git(root, "clone", "-q", "--bare", "w", "served/r.git");
    const destination = `${root}/fetched.git`;
    assertEquals((await launch(["init-bare", destination])).code, 0);
    const fetched = await launch([
      "fetch-snapshot",
      destination,
      `${served.origin}/r.git`,
      "refs/heads/main",
    ]);
    assertEquals(fetched.code, 0);
    const afterFetch = await looseObjectCount(destination);
    assert(afterFetch > 0);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assertEquals(await looseObjectCount(destination), afterFetch);
  } finally {
    await served.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("every git command the server issues maps onto a launcher operation", () => {
  const dir = "/srv/r.git";
  const oid = "a".repeat(40);
  const cases: [string[], string[]][] = [
    [["cat-file", "-t", oid], ["cat-file-type", dir, oid]],
    [["cat-file", "-s", oid], ["cat-file-size", dir, oid]],
    [["cat-file", "blob", oid], ["cat-file", dir, "blob", oid]],
    [["rev-parse", "--is-bare-repository"], ["is-bare", dir]],
    [["rev-parse", "--is-shallow-repository"], ["is-shallow", dir]],
    [
      ["rev-parse", "--verify", "--end-of-options", `${oid}^{commit}`],
      ["verify-commit", dir, oid],
    ],
    [
      ["rev-parse", "--verify", "FETCH_HEAD^{commit}"],
      ["verify-commit", dir, "FETCH_HEAD"],
    ],
    [
      ["hash-object", "-t", "blob", "--stdin", "--no-filters"],
      ["hash-object", dir, "blob"],
    ],
    [["init", "--bare"], ["init-bare", dir]],
    [
      [
        "-c",
        "credential.helper=",
        "-c",
        "core.askPass=",
        "-c",
        "http.followRedirects=false",
        "-c",
        "protocol.version=2",
        "fetch",
        "--no-tags",
        "--depth=1",
        "--",
        "https://example.test/r.git",
        "refs/heads/main",
      ],
      ["fetch-snapshot", dir, "https://example.test/r.git", "refs/heads/main"],
    ],
    [
      [
        "-c",
        "credential.helper=",
        "-c",
        "core.askPass=",
        "-c",
        "http.followRedirects=false",
        "-c",
        "protocol.version=2",
        "ls-remote",
        "--",
        "https://example.test/r.git",
        "v1",
      ],
      ["ls-remote", dir, "https://example.test/r.git", "v1"],
    ],
    [
      ["ls-tree", "-r", "-z", "--full-tree", "FETCH_HEAD", "--"],
      ["ls-tree", dir],
    ],
    [
      ["ls-tree", "-r", "-z", "--full-tree", "FETCH_HEAD", "--", "skills/a"],
      ["ls-tree", dir, "skills/a"],
    ],
    [
      [
        "-c",
        "credential.helper=",
        "-c",
        "core.askPass=",
        "-c",
        "http.followRedirects=false",
        "-c",
        "protocol.version=2",
        "fetch",
        "--no-tags",
        "--depth=1",
        "--filter=blob:none",
        "--",
        "https://example.test/r.git",
        "main",
      ],
      ["fetch", dir, "https://example.test/r.git", "main"],
    ],
    [
      [
        "-c",
        "credential.helper=",
        "-c",
        "core.askPass=",
        "-c",
        "http.followRedirects=false",
        "-c",
        "protocol.version=2",
        "-c",
        "fetch.negotiationAlgorithm=noop",
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "--filter=blob:none",
        "--",
        "https://example.test/r.git",
        oid,
        "b".repeat(64),
      ],
      [
        "fetch-blobs",
        dir,
        "https://example.test/r.git",
        oid,
        "b".repeat(64),
      ],
    ],
  ];
  for (const [args, expected] of cases) {
    assertEquals(gitLauncherArgs(dir, args), expected, args.join(" "));
  }
  for (
    const args of [
      ["-c", "alias.x=!sh", "x"],
      ["log"],
      ["cat-file", "--batch"],
      ["fetch", "--upload-pack=sh", "https://example.test/r.git"],
      ["rev-parse", "HEAD"],
      ["ls-tree", "-r", "HEAD"],
      fetchBlobs([]),
      fetchBlobs(["A".repeat(40)]),
      fetchBlobs(["a".repeat(41)]),
      fetchBlobs(["main"]),
      fetchBlobs(["--upload-pack=sh"]),
      fetchBlobs(Array(MAX_FETCH_BLOB_OBJECTS + 1).fill(oid)),
    ]
  ) {
    assertThrows(
      () => gitLauncherArgs(dir, args),
      UnsupportedGitInvocationError,
      undefined,
      args.join(" "),
    );
  }
});

Deno.test("the git launcher runs the server's reads against a real repository", async () => {
  const repo = await bareRepository();
  try {
    assertEquals(await launch(["is-bare", repo.dir]), {
      code: 0,
      stdout: "true",
    });
    assertEquals(await launch(["is-shallow", repo.dir]), {
      code: 0,
      stdout: "false",
    });
    assertEquals(
      (await launch(["verify-commit", repo.dir, repo.commit])).stdout,
      repo.commit,
    );
    assertEquals(
      (await launch(["cat-file-type", repo.dir, repo.blob])).stdout,
      "blob",
    );
    assertEquals(
      (await launch(["cat-file-size", repo.dir, repo.blob])).stdout,
      "3",
    );
    assertEquals(
      (await launch(["cat-file", repo.dir, "blob", repo.blob])).stdout,
      "hi",
    );
    assertEquals(
      (await launch(["hash-object", repo.dir, "blob"], { stdin: "hi\n" }))
        .stdout,
      repo.blob,
    );
    const fresh = `${repo.root}/fresh.git`;
    assertEquals((await launch(["init-bare", fresh])).code, 0);
    assertEquals((await launch(["is-bare", fresh])).stdout, "true");
  } finally {
    await Deno.remove(repo.root, { recursive: true });
  }
});

Deno.test("the git launcher refuses every argument list it does not define", async () => {
  const repo = await bareRepository();
  try {
    const { dir, blob } = repo;
    for (
      const args of [
        [],
        ["is-bare"],
        ["nope", dir],
        ["is-bare", "relative/r.git"],
        ["is-bare", `${dir}/../r.git`],
        ["is-bare", `${dir} -c alias.x=!sh`],
        ["is-bare", dir, "extra"],
        ["cat-file", dir, "blob", "--batch"],
        ["cat-file", dir, "-p", blob],
        ["cat-file-type", dir, "-c"],
        ["cat-file-type", dir, blob.toUpperCase()],
        ["cat-file", dir, "blob", blob, "extra"],
        ["verify-commit", dir, "HEAD"],
        ["verify-commit", dir, "--all"],
        ["hash-object", dir, "-w"],
        ["ls-tree", dir, "-x"],
        ["ls-tree", dir, "../up"],
        ["ls-tree", dir, "/etc"],
        ["ls-tree", dir, "a", "b"],
        ["fetch", dir, "ext::sh -c id", "main"],
        ["fetch", dir, "file:///etc", "main"],
        ["fetch", dir, "ssh://example.test/r.git", "main"],
        ["fetch", dir, "http://example.test/r.git", "main"],
        ["fetch", dir, "https://example.test/r.git", "--upload-pack=sh"],
        ["fetch", dir, "https://example.test/r.git", "a..b"],
        ["fetch", dir, "https://example.test/r .git", "main"],
        ["fetch", dir, "https://example.test/r.git"],
        ["ls-remote", dir, "https://example.test/r.git"],
        ["fetch-snapshot", dir, "https://example.test/r.git", "main"],
        ["fetch-snapshot", dir, "https://example.test/r.git", "refs/tags/v1"],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "refs/heads/a..b",
        ],
        ["fetch-snapshot", dir, "https://example.test/r.git", "refs/heads/"],
        ["fetch-snapshot", dir, "https://example.test/r.git", "refs/heads/$x"],
        ["fetch-snapshot", dir, "ext::sh -c id", "refs/heads/main"],
        ["fetch-snapshot", dir, "http://example.test/r.git", "refs/heads/main"],
        ["fetch-snapshot", dir, "https://example.test/r.git"],
        ["ls-remote", dir, "ext::sh -c id", "main"],
        ["ls-remote", dir, "file:///etc", "main"],
        ["ls-remote", dir, "http://example.test/r.git", "main"],
        ["ls-remote", dir, "https://example.test/r.git", "--upload-pack=sh"],
        ["ls-remote", dir, "https://example.test/r.git", "a..b"],
        ["ls-remote", dir, "https://example.test/r.git", "main", "extra"],
        ["fetch-blobs", dir, "https://example.test/r.git"],
        ["fetch-blobs", dir, "https://example.test/r.git", blob.toUpperCase()],
        ["fetch-blobs", dir, "https://example.test/r.git", `${blob}0`],
        ["fetch-blobs", dir, "https://example.test/r.git", "main"],
        ["fetch-blobs", dir, "https://example.test/r.git", "--upload-pack=sh"],
        ["fetch-blobs", dir, "https://example.test/r.git", blob, "-c"],
        ["fetch-blobs", dir, "file:///etc", blob],
        ["fetch-blobs", dir, "ext::sh -c id", blob],
        ["fetch-blobs", dir, "http://example.test/r.git", blob],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          ...Array(MAX_FETCH_BLOB_OBJECTS + 1).fill(blob),
        ],
      ]
    ) {
      assertEquals((await launch(args)).code, 64, JSON.stringify(args));
    }
  } finally {
    await Deno.remove(repo.root, { recursive: true });
  }
});

Deno.test("neither the caller's environment nor the repository's config can run a command", async () => {
  const repo = await bareRepository();
  try {
    const marker = `${repo.root}/ran`;
    // Repository config that would run a command if git honoured it here.
    await Deno.writeTextFile(
      `${repo.dir}/config`,
      `\n[core]\n\tpager = touch ${marker}-pager\n\tfsmonitor = touch ${marker}-fsmonitor\n` +
        `\thooksPath = ${repo.root}\n[alias]\n\tx = !touch ${marker}-alias\n`,
      { append: true },
    );
    const result = await launch(["cat-file", repo.dir, "blob", repo.blob], {
      env: {
        GIT_DIR: "/etc",
        GIT_CONFIG_PARAMETERS: `'core.pager'='touch ${marker}-env'`,
        GIT_SSH_COMMAND: `touch ${marker}-ssh`,
        GIT_EXTERNAL_DIFF: `touch ${marker}-diff`,
        PAGER: `touch ${marker}-pager-env`,
      },
    });
    assertEquals(result, { code: 0, stdout: "hi" });
    const ran: string[] = [];
    for await (const entry of Deno.readDir(repo.root)) {
      if (entry.name.startsWith("ran")) ran.push(entry.name);
    }
    assertEquals(ran, []);
  } finally {
    await Deno.remove(repo.root, { recursive: true });
  }
});

Deno.test("the git launcher is an executable file with no caller-chosen command", async () => {
  const script = await Deno.readTextFile(SERVER_GIT_LAUNCHER);
  assert(((await Deno.stat(SERVER_GIT_LAUNCHER)).mode! & 0o111) !== 0);
  // Every exec is env -i with a fixed command; no "$@" reaches git except
  // through local_git, whose arguments are fixed per operation.
  const commands = script.split("\n").filter((line) =>
    !line.trimStart().startsWith("#")
  ).join("\n");
  assertEquals(commands.match(/\bexec\b/g)?.length, 2);
  assertEquals(
    commands.match(/exec \/usr\/bin\/env -i \$ENVIRONMENT/g)?.length,
    2,
  );
  assertEquals(
    commands.match(/\/usr\/bin\/timeout --kill-after=5 /g)?.length,
    1,
  );
  assert(!/--upload-pack|alias\.|sshCommand=|eval /.test(commands));
});
