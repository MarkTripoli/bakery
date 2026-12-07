import { assert, assertEquals } from "@std/assert";

const profile = await Deno.readTextFile(
  new URL("../../infra/exec-boundary/apparmor/bakery-server", import.meta.url),
);

const BWRAP_MOUNT_OPTIONS = [
  "silent",
  "relatime",
  "rslave",
  "rbind",
  "bind",
  "remount",
  "ro",
  "nosuid",
  "nodev",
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

Deno.test("the server profile allows the mount options bwrap uses on / and below", () => {
  for (const target of ["/", "/**"]) {
    const allowed = mountOptionsFor(target);
    assertEquals(
      BWRAP_MOUNT_OPTIONS.filter((option) => !allowed.includes(option)),
      [],
      target,
    );
  }
});

Deno.test("the server profile allows bwrap's devpts mount", () => {
  assert(
    profile.split("\n").some((line) =>
      line.trim() === "mount fstype=devpts -> /**,"
    ),
  );
});
