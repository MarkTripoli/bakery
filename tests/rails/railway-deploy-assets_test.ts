import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertNotMatch,
} from "@std/assert";
import { SENTRY_WEB_ENVIRONMENT_NAMES } from "@bakery/config/sentry";
import { SENTRY_WEB_BUILD_ENVIRONMENT_NAMES } from "@bakery/config/sentry-build";
import { commandOutput } from "../helpers/command-output.ts";

const root = decodeURIComponent(new URL("../../", import.meta.url).pathname);
const read = (path: string): Promise<string> =>
  Deno.readTextFile(`${root}${path}`);

/** Strips full-line shell/Dockerfile/Caddyfile comments. */
const withoutComments = (text: string): string =>
  text.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");

/**
 * Exit status of `git check-ignore --no-index` for one path with only the given
 * file as core.excludesFile. gitignore semantics are the stricter of the
 * dockerignore and railwayignore ones, so a path kept here is kept by both.
 */
async function ignoreStatus(
  excludesFile: string,
  path: string,
): Promise<number> {
  const { code } = await commandOutput("git", {
    args: [
      "-C",
      root,
      "-c",
      `core.excludesFile=${root}${excludesFile}`,
      "check-ignore",
      "--no-index",
      "-q",
      path,
    ],
    stdout: "null",
    stderr: "null",
  });
  return code;
}

const keptPaths = [
  "docs/technical-design/api-catalog.json",
  "docs/technical-design/enterprise-mocks/fonts/geist-400.ttf",
  "assets/brand/logo/variants.json",
  "packages/contracts/src/contracts.ts",
  "packages/ui/src/brand/logo-assets.ts",
  "apps/server/Dockerfile",
  "infra/railway/Caddyfile",
  ".bakery-release-sha",
];
const ignoredPaths = [
  "docs/README.md",
  "docs/technical-design/ui-baselines/components.json",
  "docs/technical-design/enterprise-mocks/index.html",
  "tests/rails/workspace_test.ts",
  "apps/web/tests/placeholder.ts",
  ".env",
  "infra/.env",
  "apps/x/.env.local",
  "apps/server/coverage/lcov.info",
  "apps/web/.turbo/turbo-build.log",
  ".git/config",
  "node_modules",
  "apps/web/node_modules",
  "apps/web/dist/index.html",
  ".agents/tasks/railway-qa/plan.md",
];

Deno.test("dockerignore and railwayignore are identical and exclude the sensitive roots", async () => {
  const docker = await read(".dockerignore");
  const railway = await read(".railwayignore");
  assertEquals(docker, railway);
  const lines = docker.split("\n");
  assert(
    lines.includes("**/.env*"),
    "must exclude every .env file, nested too",
  );
  for (const pattern of ["**/.turbo", "**/coverage"]) {
    assert(lines.includes(pattern), `must exclude ${pattern} at any depth`);
  }
  assert(lines.includes("/.git"), "must exclude the git directory");
  assert(lines.includes("**/node_modules"), "must exclude installed trees");
  assert(
    !lines.some((line) => line.includes(".bakery-release-sha")),
    "the release marker must never be matched",
  );
});

Deno.test("ignore patterns are anchored the way Docker reads them", async () => {
  // Docker matches every pattern from the context root: `.env*` only hits a root
  // file, unlike gitignore. A pattern meant to match at any depth must therefore
  // start with `**/`, and any other must start with `/`, or it silently misses
  // nested files such as infra/.env. git check-ignore cannot see the difference.
  for (const file of [".dockerignore", ".railwayignore"]) {
    for (const line of (await read(file)).split("\n")) {
      const pattern = line.replace(/^!/, "");
      if (pattern === "" || pattern.startsWith("#")) continue;
      assert(
        pattern.startsWith("/") || pattern.startsWith("**/"),
        `${file}: "${line}" must start with / or **/ (Docker anchors bare names at the root)`,
      );
    }
  }
});

Deno.test("ignore rules keep every build-time read and drop the rest", async () => {
  for (const path of keptPaths) {
    if (path !== ".bakery-release-sha") {
      await Deno.stat(`${root}${path}`);
    }
    for (const file of [".dockerignore", ".railwayignore"]) {
      assertEquals(
        await ignoreStatus(file, path),
        1,
        `${path} must be kept by ${file}`,
      );
    }
  }
  for (const path of ignoredPaths) {
    for (const file of [".dockerignore", ".railwayignore"]) {
      assertEquals(
        await ignoreStatus(file, path),
        0,
        `${path} must be ignored by ${file}`,
      );
    }
  }
  // Not even the repository's own .gitignore may swallow the release marker,
  // or `railway up` (which honours .gitignore) would drop it.
  const own = await commandOutput("git", {
    args: [
      "-C",
      root,
      "check-ignore",
      "--no-index",
      "-q",
      ".bakery-release-sha",
    ],
    stdout: "null",
    stderr: "null",
  });
  assertEquals(own.code, 1, ".bakery-release-sha must not be gitignored");
});

Deno.test("every FROM is pinned by digest and shared pins agree", async () => {
  const files = [
    "apps/server/Dockerfile",
    "apps/web/Dockerfile",
    "apps/worker/Dockerfile",
    ".devcontainer/Dockerfile",
    "infra/railway/inngest.Dockerfile",
  ];
  const digests = new Map<string, Set<string>>();
  for (const file of files) {
    const stages = new Set<string>();
    for (const line of (await read(file)).split("\n")) {
      const match = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
      if (!match) continue;
      const [, image, alias] = match;
      if (!stages.has(image)) {
        assertMatch(
          image,
          /^[a-z0-9./_-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/,
          `${file}: ${image} must be pinned by tag and digest`,
        );
        const name = image.split(":")[0];
        const set = digests.get(name) ?? new Set<string>();
        set.add(image.split("@")[1]);
        digests.set(name, set);
      }
      if (alias) stages.add(alias);
    }
  }
  for (const [name, set] of digests) {
    assertEquals(set.size, 1, `${name} must use one digest across images`);
  }
  const devcontainer = await read(".devcontainer/Dockerfile");
  const nodeVersion = /^FROM node:([0-9.]+)-/m.exec(
    await read("apps/server/Dockerfile"),
  )?.[1];
  assert(nodeVersion);
  assert(
    devcontainer.includes(`FROM node:${nodeVersion}-`),
    "the Node version of the images must match .devcontainer",
  );
  for (const tool of ["bubblewrap", "procps", "tini", "util-linux"]) {
    assert(
      new RegExp(`^\\s+${tool}\\b`, "m").test(devcontainer),
      `.devcontainer runs the server, so it needs ${tool} like its image`,
    );
  }
  assert(devcontainer.includes("ln -s /usr/bin/tini /tini"));
  const railwayInngest = await read("infra/railway/inngest.Dockerfile");
  const hostedImage = /^FROM (inngest\/inngest:\S+)$/m.exec(railwayInngest)
    ?.[1];
  assert(hostedImage);
  const production = await read("infra/production/compose.yaml");
  const productionImage = /^\s+image: (inngest\/inngest:\S+)$/m.exec(
    production,
  )?.[1];
  assertEquals(
    productionImage,
    hostedImage,
    "Railway and production Compose must use the same Inngest image",
  );
  const local = await read("infra/compose.yaml");
  assertMatch(
    local,
    /^\s+image: inngest\/inngest:v[0-9.]+@sha256:[0-9a-f]{64}$/m,
    "Local Compose must pin its Inngest image by tag and digest",
  );
});

Deno.test("the secrets key lives in the node user's home everywhere it is named", async () => {
  const [dockerfile, secretsKey, prove] = await Promise.all([
    read("apps/server/Dockerfile"),
    read("infra/railway/secrets-key.sh"),
    read("infra/railway/local-proof/prove.sh"),
  ]);
  for (const source of [dockerfile, secretsKey, prove]) {
    assert(!source.includes("/home/deno"));
  }
  assert(
    dockerfile.includes(
      "install -d -o 1000 -g 1000 -m 0700 /home/node/.bakery",
    ),
  );
  assert(dockerfile.includes("ENV HOME=/home/node"));
  assert(secretsKey.includes('local dir="${1:-/home/node/.bakery}"'));
  assert(
    prove.includes(
      "/home/node/.bakery/secrets.key | tr -d '\\r')\" '600 32 node'",
    ),
  );
});

Deno.test("the pnpm installer the server image runs needs no Deno", async () => {
  const installer = await Deno.readTextFile(".devcontainer/install-pnpm.sh");
  assertEquals(/\bdeno\b|\bDeno\b/.test(installer), false);
  assert(installer.includes("node --input-type=module --eval"));
});

Deno.test("the server image gives the skill file root the private mode the server requires", async () => {
  const dockerfile = await Deno.readTextFile("apps/server/Dockerfile");
  assert(
    dockerfile.includes(
      "install -d -o 1000 -g 1000 -m 0700 /var/lib/bakery/skills",
    ),
  );
  assertEquals(
    /-m 07[0-7][0-7] [^\n]*\/var\/lib\/bakery\/skills/.exec(dockerfile)?.[0]
      .includes("0700"),
    true,
  );
});

Deno.test("server image runs Node 24 with the exec boundary's tools, no Deno, and requires the release marker", async () => {
  const dockerfile = await read("apps/server/Dockerfile");
  assertMatch(
    dockerfile,
    /^FROM node:24\.[0-9.]+-[a-z]+-slim@sha256:[0-9a-f]{64} AS tooling$/m,
  );
  assert(
    !/deno/i.test(
      withoutComments(dockerfile).replace(
        "! command -v deno",
        "",
      ),
    ),
  );
  for (
    const tool of [
      "bubblewrap",
      "libc-bin",
      "coreutils",
      "util-linux",
      "procps",
      "tini",
      "bash",
    ]
  ) {
    assert(
      dockerfile.includes(`    ${tool} \\`) ||
        dockerfile.includes(`    ${tool};`),
      tool,
    );
  }
  assert(
    dockerfile.includes("    git=1:2.47.3-0+deb13u1 \\"),
    "git is pinned to the trixie package version",
  );
  for (
    const path of [
      "/usr/local/bin/node",
      "/usr/bin/bwrap",
      "/usr/bin/ldd",
      "/usr/bin/env",
      "/usr/bin/readlink",
      "/usr/bin/mktemp",
    ]
  ) {
    assert(dockerfile.includes(`test -x ${path}`), path);
  }
  assert(
    dockerfile.includes("! command -v deno"),
    "the image must not ship Deno",
  );
  assert(dockerfile.includes("test -s /workspace/.bakery-release-sha"));
  assert(
    dockerfile.includes("--ignore-scripts"),
    "install must not run prepare",
  );
  assert(dockerfile.includes("--frozen-lockfile"));
  for (const stage of dockerfile.split(/^FROM /m).slice(1)) {
    if (stage.includes(" AS build")) continue;
    const users = [...stage.matchAll(/^USER (\S+)$/gm)].map((m) => m[1]);
    assertEquals(users.at(-1), "1000:1000", "image stages must drop root");
  }
  const runtime = dockerfile.split("AS runtime")[1];
  assertMatch(runtime, /^ENTRYPOINT \[\]$/m);
  const entrypoint = withoutComments(
    await read("infra/railway/server-entrypoint.sh"),
  );
  assertMatch(
    entrypoint,
    /export BAKERY_RUN_MAIN_INIT=\/tini\n\s+exec bash scripts\/run-main\.sh/,
  );
  assertMatch(
    entrypoint,
    /exec \/tini -s -- node --permission --allow-child-process "--allow-fs-read=\$root" \\\n\s+--disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts\/run-dispatch\.ts/,
  );
  const runMain = withoutComments(
    await read("apps/server/scripts/run-main.sh"),
  );
  assertMatch(
    runMain,
    /exec env -i "\$\{sanitized_environment\[@\]\}" \\\n\s+"\$\{init_wrapper\[@\]\}" "\$boundary" "\$\{boundary_arguments\[@\]\}" -- \\\n\s+"\$node_binary" --permission --allow-child-process/,
  );
  assert(
    !runMain.includes("  BAKERY_RUN_MAIN_INIT\n"),
    "the init variable must stay off the environment allowlist",
  );
});

Deno.test("scripts never trace, dump or place secrets on a command line", async () => {
  for (
    const file of [
      "infra/railway/server-entrypoint.sh",
      "infra/railway/inngest-start.sh",
      "infra/railway/secrets-key.sh",
    ]
  ) {
    const script = withoutComments(await read(file));
    assert(!/set\s+-[a-z]*x/.test(script), `${file} must not enable xtrace`);
    assert(!/\bprintenv\b/.test(script), `${file} must not call printenv`);
    assert(
      !/(^|[;&|(]\s*|\s)env\s*(\n|$|[;&|])/m.test(script),
      `${file}: bare env`,
    );
    assert(
      !/\bexport\s+-p\b|\bdeclare\s+-x\b/.test(script),
      `${file}: env dump`,
    );
  }
  const inngest = withoutComments(await read("infra/railway/inngest-start.sh"));
  for (
    const flag of [
      "--postgres-uri",
      "--redis-uri",
      "--signing-key",
      "--event-key",
    ]
  ) {
    assert(!inngest.includes(flag), `inngest-start.sh must not pass ${flag}`);
  }
  assertMatch(inngest, /exec inngest start\s*$/m);
  assert(inngest.includes("INNGEST_HOST='[::]'"));
  assertMatch(inngest, /INNGEST_TICK="\$\{INNGEST_TICK:-1000\}"/);
});

Deno.test("web Caddyfile proxies every server route prefix and retries across restarts", async () => {
  const caddyfile = await read("infra/railway/Caddyfile");
  const matcher = /@api path (.+)/.exec(caddyfile);
  assert(matcher, "Caddyfile needs an @api matcher");
  const tokens = matcher[1].trim().split(/\s+/);
  // Caddy's path matcher is a literal prefix test, so `/health/*` matches
  // `/health/…` and never the bare `/health`. This helper used to accept the
  // bare prefix anyway, which is how #520 shipped: the rail reported `/health`
  // covered while Caddy sent it to the SPA catch-all. Mirror Caddy exactly.
  const covers = (token: string, prefix: string): boolean =>
    token.endsWith("*")
      ? prefix.startsWith(token.slice(0, -1))
      : token === prefix;
  for (
    const prefix of [
      "/health",
      // Subpaths too: the bare prefixes above are satisfied by exact tokens,
      // so without these, dropping `/health/*`, `/v1/*` or `/api/*` would
      // pass while every subpath fell to the SPA shell.
      "/health/ready",
      "/livez",
      "/readyz",
      "/v1",
      "/v1/tasks",
      "/api",
      "/api/auth/get-session",
      "/mcp",
      "/mcp/x",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-authorization-server",
    ]
  ) {
    assert(
      tokens.some((token) => covers(token, prefix)),
      `@api must cover ${prefix}`,
    );
  }
  assert(caddyfile.includes("lb_try_duration 10s"));
  assert(caddyfile.includes("header_up X-Forwarded-For {client_ip}"));
  assert(caddyfile.includes("header_up -X-Bakery-Remote-Addr"));
  assertNotEquals(
    (await read("apps/web/Dockerfile")).indexOf("USER 10001:10001"),
    -1,
    "web image must run as an unprivileged user",
  );
});

Deno.test("the web image declares every browser telemetry build argument and ships no build token", async () => {
  const dockerfile = await read("apps/web/Dockerfile");
  const [build, runtime] = dockerfile.split("AS runtime");
  const declared = [...build.matchAll(/^ARG\s+([A-Z0-9_]+)/gm)].map((m) =>
    m[1]
  );
  const viteBuild = build.indexOf("vite build");
  assertNotEquals(viteBuild, -1, "the build stage runs vite build");
  // Railway reaches a Dockerfile build only through ARG. A web Sentry variable
  // missing from this list is silently absent from the bundle, which is how QA
  // ended up serving a SPA that never called Sentry.init.
  for (
    const name of [
      // The release is derived from the stamped SHA, asserted below.
      ...SENTRY_WEB_ENVIRONMENT_NAMES.filter((n) =>
        n !== "VITE_SENTRY_RELEASE"
      ),
      ...SENTRY_WEB_BUILD_ENVIRONMENT_NAMES.filter((n) =>
        n !== "SENTRY_AUTH_TOKEN"
      ),
    ]
  ) {
    assert(declared.includes(name), `apps/web/Dockerfile needs ARG ${name}`);
    assert(
      build.indexOf(`ARG ${name}`) < viteBuild,
      `ARG ${name} must be declared before the build that reads it`,
    );
  }
  assert(
    !declared.includes("SENTRY_AUTH_TOKEN") &&
      !/^ENV\s+SENTRY_AUTH_TOKEN/m.test(build),
    "the auth token must not be an ARG or ENV: it would land in the image history",
  );
  assertMatch(
    build,
    /RUN --mount=type=secret,id=SENTRY_AUTH_TOKEN,required=false/,
    "the auth token must come from an optional build secret mount",
  );
  assert(
    !declared.includes("VITE_SENTRY_RELEASE"),
    "the release must not be a build argument: a stale one would name a different bundle",
  );
  assertMatch(
    build,
    /VITE_SENTRY_RELEASE="bakery@\$\([^)]*\.bakery-release-sha\)"/,
    "the release must come from the SHA the deploy stamped",
  );
  // A production-mode build with a DSN and no telemetry environment defaults to
  // the `production` environment, so variables applied in the wrong order would
  // quietly file QA events as production instead of staging.
  assert(
    build.includes(
      '[ -n "$VITE_SENTRY_DSN" ] && [ -z "$VITE_SENTRY_ENVIRONMENT" ]',
    ),
    "a DSN with no VITE_SENTRY_ENVIRONMENT must fail the build",
  );
  // Hidden maps are uploaded and then deleted; one that survived would hand the
  // sources to any visitor (Caddy's 404 for *.map is the second line, not the
  // first). The published image is the Caddy stage, so no Sentry value reaches
  // a layer that ships.
  assert(
    build.includes("-name '*.map'"),
    "the build must reject surviving maps",
  );
  assertNotMatch(
    runtime,
    /SENTRY/,
    "the runtime stage must carry no Sentry value",
  );
});

Deno.test("production Caddy template and Vite proxy forward MCP and OAuth discovery", async () => {
  const release = await read("scripts/deploy/release.mjs");
  const matcher = /@api path (.+)/.exec(release);
  assert(matcher, "release.mjs needs an @api matcher");
  const tokens = matcher[1].trim().split(/\s+/);
  for (const path of ["/mcp", "/mcp/*", "/.well-known/oauth-*"]) {
    assert(tokens.includes(path), `production @api must include ${path}`);
  }
  const vite = await read("apps/web/vite.config.ts");
  for (
    const prefix of [
      "/mcp",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-authorization-server",
    ]
  ) {
    assert(vite.includes(`"${prefix}"`), `vite proxy must list ${prefix}`);
  }
  assert(
    (await read("infra/railway/Caddyfile")).includes("grace_period"),
    "web Caddyfile must bound shutdown so redeploys are not held by keep-alives",
  );
});
