// The server runs git only through infra/server-exec/git.sh. These tests pin
// that every git command the server issues maps onto a launcher operation,
// that the launcher runs it, and that nothing else gets through: no `-c`, no
// alias, no upload-pack, no other transport, no environment.
import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  serveChallengedGitRepositories,
  serveGitRepositories,
} from "../helpers/git-http-server.ts";
import { serveRefusingGit } from "../helpers/git-refusing-server.ts";
import {
  gitLauncherArgs,
  MAX_FETCH_BLOB_OBJECTS,
  SERVER_GIT_LAUNCHER,
  UnsupportedGitInvocationError,
} from "../../apps/server/src/platform/server-exec.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { execFile, execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { text as readText } from "node:stream/consumers";
import { promisify } from "node:util";
import { serve as serveHttp } from "../../apps/server/src/platform/http-serve.ts";
import process from "node:process";

const READ_TOKEN = "ghs_readTokenForTheLauncherTest0123456789";
const READ_TOKEN_BASE64 = btoa(`x-access-token:${READ_TOKEN}`);
const READ_AUTHORIZATION = `Basic ${READ_TOKEN_BASE64}`;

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
    "http.curloptResolve=example.test:443:93.184.216.34",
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

async function runLauncher(
  args: string[],
  env: Record<string, string> = {},
  stdin?: string,
) {
  const child = spawn(SERVER_GIT_LAUNCHER, args, {
    env,
    stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  child.stdin?.end(stdin);
  const [[code], stdout, stderr] = await Promise.all([
    once(child, "close"),
    readText(child.stdout!),
    readText(child.stderr!),
  ]);
  return { code, stdout, stderr };
}

async function launch(
  args: string[],
  options: { env?: Record<string, string>; stdin?: string } = {},
) {
  const { code, stdout } = await runLauncher(args, options.env, options.stdin);
  return { code, stdout: stdout.trim() };
}

async function launchForErrors(args: string[]) {
  const { code, stderr } = await runLauncher(args);
  return { code, stderr };
}

async function git(cwd: string, ...args: string[]) {
  const { stdout } = await promisify(execFile)("/usr/bin/git", [
    "-c",
    "maintenance.auto=false",
    ...args,
  ], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.test",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.test",
    },
  });
  return stdout.trim();
}

/** A bare repository with one commit holding `f` = "hi\n". */
async function bareRepository() {
  const root = await makeTempDir({ prefix: "bakery-git-launcher-" });
  await mkdir(`${root}/w`);
  await git(`${root}/w`, "init", "-q", "-b", "main");
  await writeFile(`${root}/w/f`, "hi\n");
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

test("a refused ref and an unreachable server both fail the fetch, and only the refusal names the ref", async () => {
  const refusing = await serveRefusingGit();
  const repo = await bareRepository();
  try {
    const refusingHost = new URL(refusing.url).host;
    const missing = await launchForErrors([
      "fetch",
      repo.dir,
      refusing.url,
      `${refusingHost}:127.0.0.1`,
      "0123456789abcdef0123456789abcdef01234567",
    ]);
    assert(missing.code !== 0);
    assert(missing.stderr.includes("not our ref"));
    const closed = await serveHttp(
      { hostname: "127.0.0.1", port: 0 },
      () => new Response(),
    );
    const deadPort = closed.port;
    await closed.shutdown();
    const unreachable = await launchForErrors([
      "fetch",
      repo.dir,
      `http://127.0.0.1:${deadPort}/repository.git`,
      `127.0.0.1:${deadPort}:127.0.0.1`,
      repo.commit,
    ]);
    assert(unreachable.code !== 0);
    assert(!unreachable.stderr.includes("not our ref"));
  } finally {
    await refusing.close();
    await rm(repo.root, { recursive: true });
  }
});

async function objectFiles(gitDirectory: string) {
  const names: string[] = [];
  for (
    const folder of await readdir(`${gitDirectory}/objects`, {
      withFileTypes: true,
    })
  ) {
    if (!folder.isDirectory()) continue;
    for (
      const entry of await readdir(`${gitDirectory}/objects/${folder.name}`, {
        withFileTypes: true,
      })
    ) {
      names.push(`${folder.name}/${entry.name}`);
    }
  }
  return names.sort();
}

test("a snapshot fetch keeps a blob of exactly 1 MiB and leaves out one byte more", async () => {
  const root = await makeTempDir({ prefix: "bakery-git-blob-limit-" });
  const served = await serveGitRepositories(
    `${root}/served`,
    READ_AUTHORIZATION,
  );
  try {
    await mkdir(`${root}/w`);
    await mkdir(`${root}/served`);
    await git(`${root}/w`, "init", "-q", "-b", "main");
    await writeFile(`${root}/w/exact`, new Uint8Array(1048576).fill(97));
    await writeFile(`${root}/w/over`, new Uint8Array(1048577).fill(98));
    await git(`${root}/w`, "add", ".");
    await git(`${root}/w`, "commit", "-qm", "m");
    await git(root, "clone", "-q", "--bare", "w", "served/r.git");
    await git(
      `${root}/served/r.git`,
      "config",
      "uploadpack.allowFilter",
      "true",
    );
    const blobOf = (name: string) =>
      execFileSync("git", ["-C", `${root}/w`, "rev-parse", `HEAD:${name}`], {
        encoding: "utf8",
      }).trim();
    const exact = blobOf("exact");
    const over = blobOf("over");
    const destination = `${root}/fetched.git`;
    assertEquals((await launch(["init-bare", destination])).code, 0);
    const fetched = await launch([
      "fetch-snapshot",
      destination,
      `${served.origin}/r.git`,
      `${new URL(served.origin).host}:127.0.0.1`,
      "refs/heads/main",
    ], { stdin: READ_TOKEN });
    assertEquals(fetched.code, 0);
    assertEquals((await launch(["cat-file-size", destination, exact])).code, 0);
    assert((await launch(["cat-file-size", destination, over])).code !== 0);
  } finally {
    await served.close();
    await rm(root, { recursive: true });
  }
});

test("a snapshot fetch leaves its objects in place: git does not repack them in the background", async () => {
  const root = await makeTempDir({ prefix: "bakery-git-maintenance-" });
  const served = await serveGitRepositories(
    `${root}/served`,
    READ_AUTHORIZATION,
  );
  try {
    await mkdir(`${root}/w`);
    await mkdir(`${root}/served`);
    await git(`${root}/w`, "init", "-q", "-b", "main");
    for (const value of ["938", "1151", "1199"]) {
      await writeFile(`${root}/w/demo-${value}`, `demo ${value}\n`);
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
      `${new URL(served.origin).host}:127.0.0.1`,
      "refs/heads/main",
    ], { stdin: READ_TOKEN });
    assertEquals(fetched.code, 0);
    const afterFetch = await objectFiles(destination);
    assert(afterFetch.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assertEquals(await objectFiles(destination), afterFetch);
  } finally {
    await served.close();
    await rm(root, { recursive: true });
  }
});

test("the base operations fetch one pinned commit with its files and bundle it", async () => {
  const root = await makeTempDir({ prefix: "bakery-git-base-" });
  const configs: string[] = [];
  const served = await serveChallengedGitRepositories(
    `${root}/served`,
    (authorization) => {
      configs.push(readFileSync(`${root}/fetched.git/config`, "utf8"));
      return authorization === READ_AUTHORIZATION;
    },
  );
  try {
    await mkdir(`${root}/w`);
    await mkdir(`${root}/served`);
    await git(`${root}/w`, "init", "-q", "-b", "main");
    await writeFile(`${root}/w/first`, "first\n");
    await git(`${root}/w`, "add", ".");
    await git(`${root}/w`, "commit", "-qm", "first");
    await writeFile(`${root}/w/second`, "second\n");
    await git(`${root}/w`, "add", ".");
    await git(`${root}/w`, "commit", "-qm", "second");
    const pinned = execFileSync(
      "git",
      ["-C", `${root}/w`, "rev-parse", "HEAD"],
      {
        encoding: "utf8",
      },
    ).trim();
    await git(root, "clone", "-q", "--bare", "w", "served/r.git");
    await git(
      `${root}/served/r.git`,
      "config",
      "uploadpack.allowReachableSHA1InWant",
      "true",
    );
    const destination = `${root}/fetched.git`;
    assertEquals((await launch(["init-bare", destination])).code, 0);
    const fetched = await launch([
      "fetch-base",
      destination,
      `${served.origin}/r.git`,
      `${new URL(served.origin).host}:127.0.0.1`,
      pinned,
    ], { stdin: READ_TOKEN });
    assertEquals(fetched.code, 0);
    assert(configs.length > 0);
    configs.push(await readFile(`${destination}/config`, "utf8"));
    for (const config of configs) {
      assert(
        !config.includes(READ_TOKEN_BASE64),
        "read header written to config",
      );
      assert(!config.toLowerCase().includes("extraheader"), "header in config");
    }
    assertEquals((await launch(["bundle-base", destination])).code, 0);
    const heads = execFileSync(
      "git",
      ["bundle", "list-heads", `${destination}/base.bundle`],
      { encoding: "utf8" },
    ).trim();
    assertEquals(heads, `${pinned} FETCH_HEAD`);
    await git(root, "init", "-q", "copy");
    await git(
      `${root}/copy`,
      "bundle",
      "unbundle",
      `${destination}/base.bundle`,
    );
    assertEquals(
      execFileSync("git", [
        "-C",
        `${root}/copy`,
        "ls-tree",
        "-r",
        "--name-only",
        pinned,
      ], { encoding: "utf8" }).trim(),
      "first\nsecond",
    );
  } finally {
    await served.close();
    await rm(root, { recursive: true });
  }
});

test("a remote written as a bracketed address reaches git with its pin", async () => {
  const repo = await bareRepository();
  try {
    const pinned = await launchForErrors([
      "ls-remote",
      repo.dir,
      "https://[::1]/r.git",
      "[::1]:443:[::1]",
      "main",
    ]);
    assert(pinned.code !== 0 && pinned.code !== 64);
    assert(pinned.stderr.includes("::1"));
  } finally {
    await rm(repo.root, { recursive: true });
  }
});

test("every git command the server issues maps onto a launcher operation", () => {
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
        "-c",
        "http.curloptResolve=example.test:443:93.184.216.34",
        "fetch",
        "--no-tags",
        "--depth=1",
        "--",
        "https://example.test/r.git",
        "refs/heads/main",
      ],
      [
        "fetch-snapshot",
        dir,
        "https://example.test/r.git",
        "example.test:443:93.184.216.34",
        "refs/heads/main",
      ],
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
        "http.curloptResolve=example.test:443:93.184.216.34",
        "ls-remote",
        "--",
        "https://example.test/r.git",
        "v1",
      ],
      [
        "ls-remote",
        dir,
        "https://example.test/r.git",
        "example.test:443:93.184.216.34",
        "v1",
      ],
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
        "-c",
        "http.curloptResolve=example.test:443:93.184.216.34",
        "fetch",
        "--no-tags",
        "--depth=1",
        "--filter=blob:none",
        "--",
        "https://example.test/r.git",
        "main",
      ],
      [
        "fetch",
        dir,
        "https://example.test/r.git",
        "example.test:443:93.184.216.34",
        "main",
      ],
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
        "http.curloptResolve=example.test:443:93.184.216.34",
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
        "example.test:443:93.184.216.34",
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

test("the git launcher runs the server's reads against a real repository", async () => {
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
    await rm(repo.root, { recursive: true });
  }
});

test("the git launcher refuses every argument list it does not define", async () => {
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
        ["fetch", dir, "ext::sh -c id", "x:443:93.184.216.34", "main"],
        ["fetch", dir, "file:///etc", "x:443:93.184.216.34", "main"],
        [
          "fetch",
          dir,
          "ssh://example.test/r.git",
          "x:443:93.184.216.34",
          "main",
        ],
        [
          "fetch",
          dir,
          "http://example.test/r.git",
          "x:443:93.184.216.34",
          "main",
        ],
        [
          "fetch",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "--upload-pack=sh",
        ],
        [
          "fetch",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "a..b",
        ],
        [
          "fetch",
          dir,
          "https://example.test/r .git",
          "example.test:443:93.184.216.34",
          "main",
        ],
        [
          "fetch",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
        ],
        [
          "ls-remote",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
        ],
        ["ls-remote", dir, "ext::sh -c id", "x:443:93.184.216.34", "main"],
        [
          "ls-remote",
          dir,
          "https://a@example.test/r.git",
          "a@example.test:443:93.184.216.34",
          "main",
        ],
        [
          "fetch",
          dir,
          "https://a:b@example.test/r.git",
          "a:b@example.test:443:93.184.216.34",
          "main",
        ],
        [
          "ls-remote",
          dir,
          "https://ex%61mple.test/r.git",
          "ex%61mple.test:443:93.184.216.34",
          "main",
        ],
        [
          "fetch",
          dir,
          "https://example.test%2F/r.git",
          "example.test%2F:443:93.184.216.34",
          "main",
        ],
        [
          "fetch-blobs",
          dir,
          "https://a@example.test/r.git",
          "a@example.test:443:93.184.216.34",
          blob,
        ],
        [
          "ls-remote",
          dir,
          "https://[2606:4700::1]/r.git",
          "[2606:4700::1]:93.184.216.34",
          "main",
        ],
        [
          "ls-remote",
          dir,
          "https://[2606:4700::1/r.git",
          "[2606:4700::1:443:93.184.216.34",
          "main",
        ],
        ["ls-remote", dir, "file:///etc", "x:443:93.184.216.34", "main"],
        [
          "ls-remote",
          dir,
          "http://example.test/r.git",
          "x:443:93.184.216.34",
          "main",
        ],
        [
          "ls-remote",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "--upload-pack=sh",
        ],
        [
          "ls-remote",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "a..b",
        ],
        [
          "ls-remote",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "main",
          "extra",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "main",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "refs/tags/v1",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "refs/heads/a..b",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "refs/heads/",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "refs/heads/$x",
        ],
        [
          "fetch-snapshot",
          dir,
          "ext::sh -c id",
          "x:443:93.184.216.34",
          "refs/heads/main",
        ],
        [
          "fetch-snapshot",
          dir,
          "http://example.test/r.git",
          "x:443:93.184.216.34",
          "refs/heads/main",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "refs/heads/main",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://example.test/r.git",
          "other.test:443:93.184.216.34",
          "refs/heads/main",
        ],
        [
          "fetch-snapshot",
          dir,
          "https://a@example.test/r.git",
          "a@example.test:443:93.184.216.34",
          "refs/heads/main",
        ],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
        ],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          blob.toUpperCase(),
        ],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          `${blob}0`,
        ],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "main",
        ],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          "--upload-pack=sh",
        ],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          blob,
          "-c",
        ],
        ["fetch-blobs", dir, "file:///etc", "x:443:93.184.216.34", blob],
        ["fetch-blobs", dir, "ext::sh -c id", "x:443:93.184.216.34", blob],
        [
          "fetch-blobs",
          dir,
          "http://example.test/r.git",
          "x:443:93.184.216.34",
          blob,
        ],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          "example.test:443:93.184.216.34",
          ...Array(MAX_FETCH_BLOB_OBJECTS + 1).fill(blob),
        ],
        ["fetch", dir, "https://example.test/r.git", "main"],
        [
          "fetch",
          dir,
          "https://example.test/r.git",
          "other.test:443:93.184.216.34",
          "main",
        ],
        [
          "fetch",
          dir,
          "https://example.test/r.git",
          "example.test:444:93.184.216.34",
          "main",
        ],
        [
          "fetch",
          dir,
          "https://example.test/r.git",
          "example.test:443:",
          "main",
        ],
        [
          "fetch",
          dir,
          "https://example.test/r.git",
          "example.test:443:1.2.3.4,5.6.7.8",
          "main",
        ],
        [
          "ls-remote",
          dir,
          "https://example.test/r.git",
          "example.test:443:a b",
          "main",
        ],
        [
          "fetch-blobs",
          dir,
          "https://example.test/r.git",
          "other.test:443:93.184.216.34",
          blob,
        ],
      ]
    ) {
      assertEquals((await launch(args)).code, 64, JSON.stringify(args));
    }
  } finally {
    await rm(repo.root, { recursive: true });
  }
});

test("neither the caller's environment nor the repository's config can run a command", async () => {
  const repo = await bareRepository();
  try {
    const marker = `${repo.root}/ran`;
    await appendFile(
      `${repo.dir}/config`,
      `\n[core]\n\tpager = touch ${marker}-pager\n\tfsmonitor = touch ${marker}-fsmonitor\n` +
        `\thooksPath = ${repo.root}\n[alias]\n\tx = !touch ${marker}-alias\n`,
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
    for (const entry of await readdir(repo.root, { withFileTypes: true })) {
      if (entry.name.startsWith("ran")) ran.push(entry.name);
    }
    assertEquals(ran, []);
  } finally {
    await rm(repo.root, { recursive: true });
  }
});

test("the git launcher is an executable file with no caller-chosen command", async () => {
  const source = await readFile(SERVER_GIT_LAUNCHER, "utf8");
  assert(((await stat(SERVER_GIT_LAUNCHER)).mode! & 0o111) !== 0);
  const launcher = await import(new URL(`file://${SERVER_GIT_LAUNCHER}`).href);
  assertEquals(source.match(/\bspawn\(/g)?.length, 1);
  assert(!/shell\s*:|execSync|execFile|eval\(/.test(source));
  assertEquals(source.match(/"\/usr\/bin\/timeout"/g)?.length, 1);
  assertEquals(source.match(/"--kill-after=5"/g)?.length, 1);
  assert(!/--upload-pack|alias\.|sshCommand=/.test(source));
  const remote = launcher.gitPlan([
    "ls-remote",
    "/r.git",
    "http://127.0.0.1:8080/r.git",
    "127.0.0.1:8080:127.0.0.1",
    "main",
  ]);
  assertEquals(remote.env, launcher.environment("https:http"));
  assertEquals(
    launcher.gitPlan(["is-bare", "/r.git"]).env,
    launcher.environment(""),
  );
  assertEquals(Object.keys(launcher.environment("https")).sort(), [
    "GCM_INTERACTIVE",
    "GIT_ALLOW_PROTOCOL",
    "GIT_ASKPASS",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_NOSYSTEM",
    "GIT_NO_LAZY_FETCH",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_PROTOCOL_FROM_USER",
    "GIT_TERMINAL_PROMPT",
    "HOME",
    "LC_ALL",
    "PATH",
    "SSH_ASKPASS",
    "XDG_CONFIG_HOME",
  ]);
});
