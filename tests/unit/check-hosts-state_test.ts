import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  addHost,
  alreadyAllowed,
  draftOf,
  hostProblem,
  hostsToSave,
  isChanged,
  isHostName,
  loadStateOf,
  parseHostParam,
  readHostInput,
  refusalOf,
  removeHost,
  sourceOf,
} from "../../apps/web/src/pages/projects/check-hosts-state.ts";

const saved = (over: Record<string, unknown> = {}) =>
  ({
    repositoryId: "r1",
    version: 2,
    hosts: [
      {
        host: "jsr.io",
        source: "default",
        foundIn: "deno.json",
        addedByName: null,
        addedAt: null,
      },
      {
        host: "registry.npmjs.org",
        source: "default",
        foundIn: "package.json",
        addedByName: null,
        addedAt: null,
      },
      {
        host: "cdn.example.com",
        source: "added",
        foundIn: null,
        addedByName: "Ada",
        addedAt: "2026-12-01T10:00:00.000Z",
      },
    ],
    removedDefaults: ["npm.jsr.io"],
    defaultsReadable: true,
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...over,
  }) as never;

test("a host name has two or more labels and is no address or loopback name", () => {
  assertEquals(isHostName("registry.npmjs.org"), true);
  assertEquals(isHostName("a-b.example.co"), true);
  assertEquals(isHostName("localhost"), false);
  assertEquals(isHostName("app.localhost"), false);
  assertEquals(isHostName("10.0.0.1"), false);
  assertEquals(isHostName("0x7f.example.com"), false);
  assertEquals(isHostName("123.example.com"), false);
  assertEquals(isHostName("printer.local"), false);
  assertEquals(isHostName("db.internal"), false);
  assertEquals(isHostName("nas.lan"), false);
  assertEquals(isHostName("1.0.0.127.in-addr.arpa"), false);
  assertEquals(isHostName("xn--bcher-kva.example"), false);
  assertEquals(isHostName("localdomain"), false);
  assertEquals(isHostName("*.example.com"), false);
  assertEquals(isHostName("-bad.example.com"), false);
  assertEquals(isHostName("example.com."), false);
  assertEquals(isHostName(`${"a".repeat(64)}.com`), false);
});

test("a pasted address keeps only its host name and says so", () => {
  assertEquals(readHostInput("https://JSR.io/@std/path?x=1"), {
    kind: "host",
    host: "jsr.io",
    keptOnlyHost: true,
  });
  assertEquals(readHostInput("  Registry.NPMJS.org "), {
    kind: "host",
    host: "registry.npmjs.org",
    keptOnlyHost: false,
  });
  assertEquals(readHostInput("registry.npmjs.org/pkg"), {
    kind: "host",
    host: "registry.npmjs.org",
    keptOnlyHost: true,
  });
});

test("an empty, wildcard, port or credential entry is refused", () => {
  assertEquals(readHostInput("   "), { kind: "empty" });
  assertEquals(readHostInput("*.example.com"), { kind: "invalid" });
  assertEquals(readHostInput("example.com:8080"), { kind: "invalid" });
  assertEquals(readHostInput("https://user:pw@example.com"), {
    kind: "invalid",
  });
  assertEquals(readHostInput("https://127.0.0.1/"), { kind: "invalid" });
});

test("the draft starts as the saved list, defaults first, with new hosts last", () => {
  const draft = draftOf(saved());
  assertEquals(draft.rows.map((row) => row.host), [
    "jsr.io",
    "registry.npmjs.org",
    "cdn.example.com",
  ]);
  const more = addHost(draft, "api.example.com");
  assertEquals(more.rows.map((row) => row.host), [
    "jsr.io",
    "registry.npmjs.org",
    "cdn.example.com",
    "api.example.com",
  ]);
  assertEquals(sourceOf(more.rows[3]!), { kind: "new" });
  assertEquals(sourceOf(more.rows[2]!), {
    kind: "added",
    name: "Ada",
    at: "2026-12-01T10:00:00.000Z",
  });
  assertEquals(sourceOf(more.rows[0]!), {
    kind: "default",
    foundIn: "deno.json",
  });
});

test("removing a default lists it as removed, and adding it back restores it", () => {
  const draft = draftOf(saved());
  const without = removeHost(draft, "jsr.io");
  assertEquals(without.removedDefaults, ["jsr.io", "npm.jsr.io"]);
  assertEquals(isChanged(without, saved()), true);
  const back = addHost(without, "jsr.io");
  assertEquals(back.removedDefaults, ["npm.jsr.io"]);
  assertEquals(
    back.rows.find((row) => row.host === "jsr.io")?.source,
    "default",
  );
  assertEquals(isChanged(back, saved()), false);
});

test("removing an added host does not list it as a removed default", () => {
  const without = removeHost(draftOf(saved()), "cdn.example.com");
  assertEquals(without.removedDefaults, ["npm.jsr.io"]);
});

test("a duplicate, an invalid entry and a thirty-third host are named", () => {
  const draft = draftOf(saved());
  assertEquals(hostProblem(draft, readHostInput("jsr.io")), "duplicate");
  assertEquals(hostProblem(draft, readHostInput("")), "empty");
  assertEquals(hostProblem(draft, readHostInput("nope")), "invalid");
  assertEquals(hostProblem(draft, readHostInput("new.example.com")), null);
  const full = Array.from(
    { length: 32 },
    (_, index) =>
      addHost({ rows: [], removedDefaults: [] }, `h${index}.example.com`),
  ).reduce((all, next) => ({ ...all, rows: [...all.rows, ...next.rows] }), {
    rows: [] as never[],
    removedDefaults: [],
  });
  assertEquals(hostProblem(full, readHostInput("more.example.com")), "tooMany");
});

test("the list sent is every host, sorted, with nothing else", () => {
  assertEquals(
    hostsToSave(addHost(draftOf(saved()), "a.example.com")),
    ["a.example.com", "cdn.example.com", "jsr.io", "registry.npmjs.org"],
  );
});

test("an address parameter keeps valid host names once, at most thirty-two", () => {
  assertEquals(parseHostParam("JSR.io, jsr.io,bad,npm.jsr.io"), [
    "jsr.io",
    "npm.jsr.io",
  ]);
  assertEquals(parseHostParam(undefined), []);
  assertEquals(
    parseHostParam(
      Array.from({ length: 40 }, (_, index) => `h${index}.example.com`).join(
        ",",
      ),
    ).length,
    32,
  );
});

test("the card is loading, failed, empty or ready from what was read", () => {
  const read = (over: Record<string, unknown>) =>
    ({ isPending: false, isError: false, data: undefined, ...over }) as never;
  assertEquals(loadStateOf(read({ isPending: true })), "loading");
  assertEquals(loadStateOf(read({ isError: true })), "error");
  assertEquals(
    loadStateOf(
      read({ data: saved({ hosts: [], removedDefaults: [] }) }),
    ),
    "empty",
  );
  assertEquals(loadStateOf(read({ data: saved() })), "ready");
  assertEquals(
    loadStateOf(read({ isError: true, data: saved() })),
    "ready",
  );
});

test("a refusal names the host at its path and the kind of problem", () => {
  const hosts = ["a.example.com", "b.example.com"];
  assertEquals(refusalOf("check_host_invalid", "/hosts/1", hosts), {
    problem: "invalid",
    host: "b.example.com",
  });
  assertEquals(refusalOf("check_host_duplicate", "hosts.0", hosts), {
    problem: "duplicate",
    host: "a.example.com",
  });
  assertEquals(refusalOf("check_hosts_too_many", "/hosts/32", hosts), {
    problem: "tooMany",
    host: null,
  });
  assertEquals(refusalOf("other", "/hosts/0", hosts), null);
});

test("a host named in a link that is already saved is reported as allowed", () => {
  assertEquals(
    alreadyAllowed(saved() as never, ["jsr.io", "other.example.com"]),
    ["jsr.io"],
  );
  assertEquals(alreadyAllowed(saved() as never, ["other.example.com"]), []);
});
