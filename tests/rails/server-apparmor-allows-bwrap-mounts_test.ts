import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";

const profile = await readFile(
  new URL("../../infra/exec-boundary/apparmor/bakery-server", import.meta.url),
  "utf8",
);

const BWRAP_MOUNT_OPTIONS = [
  "silent",
  "ro",
  "rw",
  "remount",
  "bind",
  "rbind",
  "nosuid",
  "nodev",
  "noexec",
  "relatime",
  "rslave",
  "slave",
  "private",
  "rprivate",
] as const;

function mountOptionsFor(target: string): string[] {
  const rule = profile.split("\n").map((line) => line.trim()).find((line) =>
    line.startsWith("mount options in (") && line.endsWith(`-> ${target},`)
  );
  assert(rule !== undefined, `a mount options rule for ${target}`);
  return rule.slice(rule.indexOf("(") + 1, rule.indexOf(")")).split(",").map(
    (option) => option.trim(),
  );
}

test("the server profile allows exactly the mount options bwrap uses on / and below", () => {
  for (const target of ["/", "/**"]) {
    assertEquals(
      mountOptionsFor(target).toSorted(),
      [...BWRAP_MOUNT_OPTIONS].toSorted(),
      target,
    );
  }
});

test("the server profile allows bwrap's devpts mount", () => {
  assert(
    profile.split("\n").some((line) =>
      line.trim() === "mount fstype=devpts -> /**,"
    ),
  );
});
