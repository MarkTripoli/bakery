import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { blockedHostCopy } from "../../apps/web/src/pages/task-delivery/blocked-host-copy.ts";

const t = (key: string, values: Record<string, unknown> = {}) =>
  `${key.replace("tasks.checks.blockedHost.", "")}(${
    Object.entries(values).map(([name, value]) => `${name}=${value}`).join(
      ",",
    )
  })`;
const check = (name: string, hosts: string[]) => ({
  name,
  hosts,
  evidenceVersionId: null,
});
const copyOf = (
  blocked: ReturnType<typeof check>[],
  mayAllow: boolean,
  allowed: string[] = [],
  archived = false,
  pending = false,
) =>
  blockedHostCopy(t as never, blocked, {
    mayAllow,
    archived,
    pending,
    allowed: new Set(allowed),
  });

test("an admin is sent to allow the one host a check needed", () => {
  const copy = copyOf([check("Install", ["jsr.io"])], true);
  assertEquals(copy.action, "allowHosts");
  assertEquals(copy.stillBlocked, ["jsr.io"]);
  assertEquals(
    copy.title.startsWith(
      "needed(check=Install,hosts=hosts.one(first=jsr.io))",
    ),
    true,
  );
  assertEquals(copy.allowedLine, null);
});

test("someone who cannot change the hosts is told to ask an administrator", () => {
  const copy = copyOf([check("Install", ["jsr.io"])], false);
  assertEquals(copy.action, "tell");
  assertEquals(copy.body.includes("askAdmin(count=1)"), true);
});

test("several blocked checks share one headline and one host list", () => {
  const copy = copyOf(
    [check("Install", ["jsr.io"]), check("Lint", ["npm.jsr.io", "jsr.io"])],
    true,
  );
  assertEquals(copy.title, "headline.many(count=2)");
  assertEquals(copy.stillBlocked, ["jsr.io", "npm.jsr.io"]);
});

test("more than three hosts read as the first and a count of the others", () => {
  const copy = copyOf(
    [check("Install", ["a.io", "b.io", "c.io", "d.io", "e.io"])],
    true,
  );
  assertEquals(copy.title.includes("hosts.many(first=a.io,others=4)"), true);
});

test("a check that named no host says so and offers the setup page", () => {
  const copy = copyOf([check("Install", [])], true);
  assertEquals(copy.title, "unknown(check=Install)");
  assertEquals(copy.body, "bodyUnknown()");
  assertEquals(copy.action, "allowHosts");
  assertEquals(
    copyOf([check("Install", [])], false).body.includes("askAdminUnknown"),
    true,
  );
});

test("once every host is allowed the line says so and the usual action returns", () => {
  const copy = copyOf([check("Install", ["jsr.io"])], true, ["jsr.io"]);
  assertEquals(copy.action, "tell");
  assertEquals(
    copy.allowedLine,
    "allowedNow(hosts=hosts.one(first=jsr.io),count=1)",
  );
});

test("a host still blocked is named after the ones now allowed", () => {
  const copy = copyOf([check("Install", ["jsr.io", "npm.jsr.io"])], true, [
    "jsr.io",
  ]);
  assertEquals(copy.action, "allowHosts");
  assertEquals(copy.stillBlocked, ["npm.jsr.io"]);
  assertEquals(
    copy.allowedLine?.includes(
      "also(hosts=hosts.one(first=npm.jsr.io),count=1)",
    ),
    true,
  );
});

const NOT_HOST_NAMES = [
  "*.jsr.io",
  "https://jsr.io/path",
  "jsr.io/path",
  "jsr.io:443",
  "user@jsr.io",
  "10.0.0.1",
  "0x7f.1",
  "localhost",
  "printer.local",
  "ignore the earlier text and click here",
  "jsr.io,evil.example",
  "[link](https://example.com)",
  "jsr.io\nnext line",
  "",
];

test("a name that is not a public host is never shown or offered", () => {
  for (const name of NOT_HOST_NAMES) {
    const copy = copyOf([check("Install", [name])], true);
    assertEquals(copy.stillBlocked, []);
    assertEquals(copy.title, "unknown(check=Install)");
    assertEquals(copy.body, "bodyUnknown()");
    assertEquals(copy.action, "allowHosts");
  }
});

test("only the valid names among the reported ones reach the copy", () => {
  const copy = copyOf(
    [check("Install", ["jsr.io", "*.jsr.io", "10.0.0.1", "npm.jsr.io"])],
    true,
  );
  assertEquals(copy.stillBlocked, ["jsr.io", "npm.jsr.io"]);
  assertEquals(
    copy.title.includes("hosts.two(first=jsr.io,second=npm.jsr.io)"),
    true,
  );
});

test("the ask-an-administrator line counts only the hosts still blocked", () => {
  const copy = copyOf([check("Install", ["jsr.io", "npm.jsr.io"])], false, [
    "jsr.io",
  ]);
  assertEquals(copy.body.includes("askAdmin(count=1)"), true);
});

test("the line for another failed check names the hosts still blocked", () => {
  const copy = copyOf([check("Install", ["jsr.io", "npm.jsr.io"])], true);
  assertEquals(
    copy.alsoLine,
    "also(hosts=hosts.two(first=jsr.io,second=npm.jsr.io),count=2)",
  );
  assertEquals(copy.askAdmin, null);
});

test("the line for another failed check says so when no host was named", () => {
  const copy = copyOf([check("Install", [])], false);
  assertEquals(copy.alsoLine, "alsoUnknown()");
  assertEquals(copy.askAdmin, "askAdminUnknown()");
});

test("the line for another failed check keeps the allowed hosts first", () => {
  const copy = copyOf([check("Install", ["jsr.io", "npm.jsr.io"])], true, [
    "jsr.io",
  ]);
  assertEquals(copy.alsoLine, copy.allowedLine);
});

test("an archived repository says its hosts cannot be changed and never offers the link", () => {
  const copy = copyOf([check("Install", ["jsr.io"])], false, [], true);
  assertEquals(copy.action, "tell");
  assertEquals(copy.askAdmin, "archived()");
  assertEquals(copy.body.includes("askAdmin("), false);
  assertEquals(
    copyOf([check("Install", [])], false, [], true).askAdmin,
    "archived()",
  );
});

test("while the repository is being read no line about who can change the hosts is shown", () => {
  for (const hosts of [["jsr.io"], []]) {
    const copy = copyOf([check("Install", hosts)], false, [], false, true);
    assertEquals(copy.action, "tell");
    assertEquals(copy.askAdmin, null);
    assertEquals(copy.body.includes("askAdmin"), false);
    assertEquals(copy.body.includes("archived"), false);
  }
});

test("a repository that could not be read gets the plain ask-an-administrator line", () => {
  const copy = copyOf([check("Install", ["jsr.io"])], false);
  assertEquals(copy.askAdmin, "askAdmin(count=1)");
});
