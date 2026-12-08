import { tmpdir } from "node:os";
import { mkdir, rm, writeFile, mkdtemp } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import { join } from "node:path";
import { commandOutput } from "../helpers/command-output.ts";
import { test } from "node:test";

const repository = new URL("../../", import.meta.url).pathname.replace(
  /\/$/,
  "",
);

async function composeArgs(
  restriction: string | null,
  env: Record<string, string> = {},
): Promise<{ args: string[]; uid: string; gid: string }> {
  const scratch = await mkdtemp(join(tmpdir(), "bakery-compose-"));
  try {
    const bin = join(scratch, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "docker"),
      '#!/bin/sh\nprintf "%s\\n" "$BAKERY_SERVER_UID" "$BAKERY_SERVER_GID" "$@"\n',
      { mode: 0o755 },
    );
    const sysctl = join(scratch, "restrict");
    if (restriction !== null) await writeFile(sysctl, restriction);
    const output = await commandOutput("/bin/bash", {
      args: [join(repository, "scripts/deploy/compose.sh"), "-p", "demo", "up"],
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        BAKERY_USERNS_RESTRICTION_FILE: sysctl,
        ...env,
      },
      clearEnv: true,
    });
    const stderr = new TextDecoder().decode(output.stderr);
    if (env.EXPECT_REFUSAL) {
      assertEquals(output.code, 64, stderr);
      return { args: [], uid: "", gid: "" };
    }
    assertEquals(output.code, 0, stderr);
    assertEquals(
      stderr.includes(
        `sudo install -m 0644 ${repository}/infra/exec-boundary/apparmor/bakery-server /etc/apparmor.d/bakery-server && sudo apparmor_parser -r -W /etc/apparmor.d/bakery-server`,
      ),
      restriction?.trim() === "1",
    );
    const [uid, gid, ...args] = new TextDecoder().decode(output.stdout).trim()
      .split("\n");
    return { args, uid, gid };
  } finally {
    await rm(scratch, { recursive: true });
  }
}

const id = async (flag: string) =>
  new TextDecoder().decode(
    (await commandOutput("id", { args: [flag] })).stdout,
  ).trim();

test("the server runs as the invoking host user unless the uid is set", async () => {
  const unset = await composeArgs(null);
  assertEquals([unset.uid, unset.gid], [await id("-u"), await id("-g")]);
  const set = await composeArgs(null, {
    BAKERY_SERVER_UID: "4242",
    BAKERY_SERVER_GID: "4343",
  });
  assertEquals([set.uid, set.gid], ["4242", "4343"]);
  const sudo = await composeArgs(null, { SUDO_UID: "4545", SUDO_GID: "4646" });
  assertEquals([sudo.uid, sudo.gid], ["4545", "4646"]);
});

test("the server never defaults to root", async () => {
  await composeArgs(null, { BAKERY_SERVER_UID: "0", EXPECT_REFUSAL: "1" });
  await composeArgs(null, { SUDO_UID: "0", EXPECT_REFUSAL: "1" });
});

test("the AppArmor overlay is added only on hosts that restrict user namespaces", async () => {
  const base = ["compose", "-f", `${repository}/infra/compose.yaml`];
  const overlay = ["-f", `${repository}/infra/compose.apparmor.yaml`];
  const tail = ["-p", "demo", "up"];
  assertEquals((await composeArgs("1\n")).args, [...base, ...overlay, ...tail]);
  assertEquals((await composeArgs("0\n")).args, [...base, ...tail]);
  assertEquals((await composeArgs(null)).args, [...base, ...tail]);
});
