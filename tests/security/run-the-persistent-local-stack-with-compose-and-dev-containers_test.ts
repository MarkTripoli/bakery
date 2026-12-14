import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  createDispatchLaunch,
  dispatchEnvironment,
} from "../../apps/server/scripts/run-dispatch.ts";
import process from "node:process";
import { readFile } from "node:fs/promises";
import { commandOutput } from "../helpers/command-output.ts";

type ComposeService = {
  image?: string;
  build?: { dockerfile?: string; target?: string };
  profiles?: string[];
  ports?: Array<{ host_ip?: string; published?: string; target?: number }>;
  command?: string[];
  environment?: Record<string, string | null>;
  networks?: Record<string, unknown>;
  volumes?: Array<string | { source?: string; target?: string }>;
  read_only?: boolean;
  user?: string;
  cap_drop?: string[];
  security_opt?: string[];
  working_dir?: string;
  healthcheck?: unknown;
  depends_on?: Record<string, unknown>;
};

test("dispatcher child environment excludes unrelated credentials", () => {
  const inherited = {
    PATH: "/usr/bin",
    INNGEST_EVENT_KEY: "required-event-key",
    INNGEST_URL: "http://127.0.0.1:8288",
    DATABASE_URL: "postgres://excluded",
    BAKERY_ADMIN_DATABASE_URL: "postgres://excluded-admin",
    BETTER_AUTH_SECRET: "excluded-auth-secret",
    GITHUB_TOKEN: "excluded-github-token",
  };
  const environment = dispatchEnvironment(inherited);
  assertEquals(environment.INNGEST_EVENT_KEY, "required-event-key");
  assertEquals(environment.INNGEST_URL, "http://127.0.0.1:8288");
  for (
    const excluded of [
      "DATABASE_URL",
      "BAKERY_ADMIN_DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "GITHUB_TOKEN",
    ]
  ) {
    assertEquals(environment[excluded], undefined, `${excluded} leaked`);
  }
  const launch = createDispatchLaunch(inherited);
  assertEquals(launch.clearEnv, true);
  assertEquals(launch.env, environment);
});

test("dispatcher child keeps the private Inngest suffix without leaking secrets or DENO_DIR", () => {
  const inherited = {
    PATH: "/usr/bin",
    DENO_DIR: "/deno-dir",
    HOME: "/root",
    BAKERY_ENV: "production",
    INNGEST_EVENT_KEY: "required-event-key",
    INNGEST_URL: "http://inngest.railway.internal:8288",
    BAKERY_INNGEST_PRIVATE_HOST_SUFFIX: ".railway.internal",
    DATABASE_URL: "postgres://excluded",
    BETTER_AUTH_SECRET: "excluded-auth-secret",
    BAKERY_SECRETS_KEY_B64: "excluded-secrets-key",
  };
  const environment = dispatchEnvironment(inherited);
  assertEquals(
    environment.BAKERY_INNGEST_PRIVATE_HOST_SUFFIX,
    ".railway.internal",
  );
  for (
    const excluded of [
      "HOME",
      "DENO_DIR",
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "BAKERY_SECRETS_KEY_B64",
    ]
  ) {
    assertEquals(environment[excluded], undefined, `${excluded} leaked`);
  }
  assertEquals(createDispatchLaunch(inherited).env, environment);
});

const readCompose = async (
  overrides: Record<string, string | undefined> = {},
  extraFiles: string[] = [],
): Promise<Record<string, unknown>> => {
  const environment: Record<string, string> = {
    ...process.env as Record<string, string>,
    BETTER_AUTH_SECRET: "bakery-compose-security-test-secret",
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete environment[name];
    else environment[name] = value;
  }
  const result = await commandOutput("docker", {
    args: [
      "compose",
      "--profile",
      "worker",
      "-f",
      "infra/compose.yaml",
      ...extraFiles.flatMap((file) => ["-f", file]),
      "config",
      "--format",
      "json",
    ],
    cwd: process.cwd(),
    env: environment,
    clearEnv: true,
  });
  if (!result.success) {
    throw new Error(
      "Docker/Compose is unavailable; security validation fails closed: " +
        new TextDecoder().decode(result.stderr),
    );
  }
  return JSON.parse(new TextDecoder().decode(result.stdout));
};

test("compose preserves optional server configuration intent", async () => {
  const optionalNames = [
    "BAKERY_SECRETS_KEY_FILE",
    "BAKERY_SECRETS_KEY_ID",
    "BAKERY_SECRET_IDENTITY_PROVIDER_FIXTURE_FILE",
  ] as const;
  const unsetOverrides = Object.fromEntries(
    optionalNames.map((name) => [name, undefined]),
  );
  const unset = await readCompose(unsetOverrides);
  const unsetEnvironment = (unset.services as Record<string, ComposeService>)
    .server.environment ?? {};
  for (const name of optionalNames) {
    assertEquals(unsetEnvironment[name], null);
  }

  const explicitEmpty = await readCompose({
    BAKERY_SECRETS_KEY_FILE: "",
    BAKERY_SECRETS_KEY_ID: "",
    BAKERY_SECRET_IDENTITY_PROVIDER_FIXTURE_FILE: "",
  });
  const explicitEmptyEnvironment = (
    explicitEmpty.services as Record<string, ComposeService>
  ).server.environment ?? {};
  for (const name of optionalNames) {
    assertEquals(explicitEmptyEnvironment[name], "");
  }

  const partial = await readCompose({
    BAKERY_SECRETS_KEY_FILE: "/run/secrets/bakery-key",
    BAKERY_SECRETS_KEY_ID: undefined,
    BAKERY_SECRET_IDENTITY_PROVIDER_FIXTURE_FILE: undefined,
  });
  const partialEnvironment =
    (partial.services as Record<string, ComposeService>)
      .server.environment ?? {};
  assertEquals(
    partialEnvironment.BAKERY_SECRETS_KEY_FILE,
    "/run/secrets/bakery-key",
  );
  assertEquals(partialEnvironment.BAKERY_SECRETS_KEY_ID, null);
  assertEquals(
    partialEnvironment.BAKERY_SECRET_IDENTITY_PROVIDER_FIXTURE_FILE,
    null,
  );
});

test("local stack pins services and isolates worker credentials", async () => {
  const document = await readCompose();
  const services = document.services as Record<string, ComposeService>;
  for (
    const name of [
      "config-guard",
      "postgres",
      "redis",
      "inngest",
    ]
  ) {
    assert(services[name], `${name} service is required`);
    assert(
      services[name].image?.includes("@sha256:"),
      `${name} image must use a digest`,
    );
  }
  assertEquals(services.worker?.build?.dockerfile, "apps/worker/Dockerfile");
  const workerDockerfile = await readFile("apps/worker/Dockerfile", "utf8");
  assert(
    /^FROM node:24\.23\.0-trixie-slim@sha256:[0-9a-f]{64}$/m.test(
      workerDockerfile,
    ),
    "the worker image must use a digest-pinned Node base",
  );
  const serverBuild = services.server?.build;
  assertEquals(serverBuild?.dockerfile, "apps/server/Dockerfile");
  assertEquals(serverBuild?.target, "tooling");
  const serverDockerfile = await readFile("apps/server/Dockerfile", "utf8");
  assert(
    /^FROM node:24\.[0-9.]+-[a-z]+-slim@sha256:[0-9a-f]{64} AS tooling$/m.test(
      serverDockerfile,
    ),
    "the server tooling image must use a digest-pinned Node 24 base",
  );
  const serverScripts = JSON.parse(
    await readFile("apps/server/package.json", "utf8"),
  ).scripts as Record<string, string>;
  for (const name of ["probe-runner", "agent-releases", "storage-purges"]) {
    const task = services[name];
    assertEquals(task?.build?.dockerfile, "apps/server/Dockerfile");
    assertEquals(task?.build?.target, "tooling");
    assertEquals(task?.user, "1000:1000");
    assertEquals(task?.cap_drop, ["ALL"]);
    assert(task?.security_opt?.includes("no-new-privileges:true"));
    assertEquals(task?.working_dir, "/workspace/apps/server");
    assert(
      (task?.command ?? []).join(" ").includes(`pnpm --silent run ${name};`),
      `${name} must run its server package script`,
    );
    assert(
      serverScripts[name]?.startsWith("node --permission "),
      `${name} script must run on node with the permission model`,
    );
  }
  for (const name of ["postgres", "redis", "inngest", "server"]) {
    assert(services[name].healthcheck, `${name} must have a health check`);
  }
  for (const name of ["postgres", "inngest", "server"]) {
    for (const port of services[name].ports ?? []) {
      assertEquals(
        port.host_ip,
        "127.0.0.1",
        `${name} publishes a non-loopback port`,
      );
      assert(port.published, `${name} must publish a host port`);
    }
  }

  const redisCommand = (services.redis.command ?? []).join(" ");
  assert(redisCommand.includes("--appendonly yes"));
  assert(redisCommand.includes("--appendfsync everysec"));
  assert(redisCommand.includes("--maxmemory-policy noeviction"));
  const postgresHealthcheck = JSON.stringify(services.postgres.healthcheck);
  assert(postgresHealthcheck.includes("pg_database"));
  assert(postgresHealthcheck.includes("bakery"));
  assert(postgresHealthcheck.includes("inngest"));

  const worker = services.worker;
  assertEquals(worker.profiles, ["worker"]);
  assertEquals(worker.read_only, true);
  assertEquals(worker.ports?.length ?? 0, 0);
  assertEquals(Object.keys(worker.networks ?? {}).sort(), ["app"]);
  const workerMountTargets = (worker.volumes ?? []).map((volume) =>
    typeof volume === "string" ? volume.split(":").at(-1) : volume.target
  );
  assert(workerMountTargets.includes("/workspace/apps/worker"));
  assert(workerMountTargets.includes("/workspace/packages/config"));
  assert(!workerMountTargets.includes("/workspace"));
  assert(
    !(worker.volumes ?? []).some((volume) =>
      (typeof volume === "string"
        ? volume
        : `${volume.source ?? ""}:${volume.target ?? ""}`).includes(
          "docker.sock",
        )
    ),
  );
  const workerEnvironment = Object.keys(worker.environment ?? {}).join(" ");
  assert(!workerEnvironment.includes("DATABASE_URL"));
  assert(!workerEnvironment.includes("INNGEST_SIGNING_KEY"));
  assert(!workerEnvironment.includes("BAKERY_LOCAL_"));

  const serverNetworks = Object.keys(services.server.networks ?? {});
  assert(serverNetworks.includes("infra"));
  assert(serverNetworks.includes("app"));
  assert(
    String(services.server.environment?.INNGEST_EVENT_KEY).trim().length > 0,
  );
  assert((document.volumes as Record<string, unknown>)["postgres-data"]);
  assert((document.volumes as Record<string, unknown>)["redis-data"]);
  assertEquals(
    (document.networks as Record<string, { internal?: boolean }>).infra
      .internal,
    true,
  );
  assert(
    services.server.environment?.BAKERY_PUBLIC_BASE_URL?.includes(
      "http://127.0.0.1:8000",
    ),
  );
  assertEquals(
    services.worker.environment?.BAKERY_SERVER_URL,
    "http://server:8000",
  );
  const alternate = await readCompose({ BAKERY_SERVER_PORT: "18000" });
  const alternateServer = (alternate.services as Record<string, ComposeService>)
    .server;
  assertEquals(
    alternateServer.environment?.BAKERY_PUBLIC_BASE_URL,
    "http://127.0.0.1:18000",
  );
  const devcontainer = JSON.parse(
    await readFile(".devcontainer/devcontainer.json", "utf8"),
  ) as { dockerComposeFile?: string[] };
  assertEquals(devcontainer.dockerComposeFile, [
    "../infra/compose.yaml",
    "docker-compose.override.yml",
  ]);
  const dockerfile = await readFile(".devcontainer/Dockerfile", "utf8");
  assert(dockerfile.includes("FROM node:24.23.0-trixie-slim@sha256:"));
  assert(!dockerfile.toLowerCase().includes("deno"));
  const pnpmInstaller = await readFile(".devcontainer/install-pnpm.sh", "utf8");
  assert(pnpmInstaller.includes("sha512sum --check --status -"));
  assertEquals(
    [...pnpmInstaller.matchAll(/^\s+sha512=([0-9a-f]{128})$/gm)].map((
      match,
    ) => match[1]),
    [
      "beefcdd67509c4b034208ba66f12ffad1ea578603efbe4906345cbfb928f2753b6932bf32682d060bd626cb18eed346ab19f74c1c95ba047612085afaf742c8a",
      "44b6f2f13d0221601b963adb9a3697e92dcf6213079cb6d4a7e20370e999218d7ffb0cbc849a10a6330f66557854920697c9592945edc4970b2765d9d73d9257",
    ],
  );
  for (
    const path of [
      ".devcontainer/Dockerfile",
      "apps/server/Dockerfile",
      "apps/web/Dockerfile",
    ]
  ) {
    const image = await readFile(path, "utf8");
    assert(
      /sh \/tmp\/install-pnpm\.sh \/usr\/local/.test(image),
      `${path} must install pnpm through the checksum-verifying installer`,
    );
  }
  const override = await readFile(
    ".devcontainer/docker-compose.override.yml",
    "utf8",
  );
  assert(override.includes("image: bakery-b01-02-devcontainer:local"));
  assert(override.includes("context: ../.devcontainer"));
  assert(
    dockerfile.includes("apt-get install --no-install-recommends --yes \\"),
  );
  assert(dockerfile.includes("ca-certificates=20250419+deb13u1"));
  const redisHealthcheck = JSON.stringify(services.redis.healthcheck);
  assert(redisHealthcheck.includes('"CMD-SHELL"'));
  assert(redisHealthcheck.includes("$$BAKERY_LOCAL_REDIS_PASSWORD"));
  assert(!redisHealthcheck.includes("BAKERY_LOCAL_REDIS_PASSWORD:-"));
  assert(redisHealthcheck.includes(" -e "));
  const configGuard = services["config-guard"];
  assertEquals(configGuard.ports?.length ?? 0, 0);
  assertEquals(configGuard.volumes?.length ?? 0, 0);
  assert(JSON.stringify(services.postgres.depends_on).includes("config-guard"));
  const inngestCommand = (services.inngest.command ?? []).join(" ");
  assert(inngestCommand.includes("URI-safe"));
  const serverCommand = (services.server.command ?? []).join(" ");
  assert(serverCommand.includes("URI-safe"));
  assert(serverCommand.includes("exec bash scripts/run-main.sh"));
  assert(!serverCommand.includes("deno"));
});

test("the dev container server builds its own image, not a stage of the server image", async () => {
  const config = await readCompose({}, [
    ".devcontainer/docker-compose.override.yml",
  ]) as { services: { server: { build: Record<string, string> } } };
  const { build } = config.services.server;
  assert(build.context.endsWith("/.devcontainer"), build.context);
  assertEquals(build.target, undefined);
});
