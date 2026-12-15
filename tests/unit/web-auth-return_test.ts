import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  AUTH_RETURN_TO_KEY,
  consumeReturnTo,
  isDesktopSignInReturn,
  postSignInDestination,
  rememberDestination,
  rememberReturnTo,
  SIGNED_IN_HOME,
  signedInExit,
  signedInLanding,
} from "../../apps/web/src/app/auth-return.ts";

function recordingStorage() {
  const entries = new Map<string, string>();
  return {
    entries,
    setItem(key: string, value: string) {
      entries.set(key, value);
    },
    getItem(key: string): string | null {
      return entries.get(key) ?? null;
    },
    removeItem(key: string) {
      entries.delete(key);
    },
  };
}

test("return path keeps one same-origin deep link", () => {
  const storage = recordingStorage();
  assertEquals(
    rememberReturnTo(
      {
        pathname: "/settings/appearance",
        search: "?tab=theme",
        hash: "#colors",
      },
      storage,
    ),
    "/settings/appearance?tab=theme#colors",
  );
  assertEquals(
    storage.entries.get(AUTH_RETURN_TO_KEY),
    "/settings/appearance?tab=theme#colors",
  );
});

test("rememberDestination reassembles a TanStack ParsedLocation into a stored deep link", () => {
  const storage = recordingStorage();
  assertEquals(
    rememberDestination(
      { pathname: "/settings/appearance", searchStr: "?tab=a", hash: "x" },
      storage,
    ),
    "/settings/appearance?tab=a#x",
  );
  assertEquals(
    storage.entries.get(AUTH_RETURN_TO_KEY),
    "/settings/appearance?tab=a#x",
  );

  assertEquals(
    rememberDestination(
      { pathname: "/settings/appearance", searchStr: "", hash: "" },
      storage,
    ),
    "/settings/appearance",
  );
  assertEquals(
    storage.entries.get(AUTH_RETURN_TO_KEY),
    "/settings/appearance",
  );
});

test("protocol-relative and unavailable storage never store a target", () => {
  const storage = recordingStorage();
  assertEquals(
    rememberReturnTo(
      { pathname: "//evil.example", search: "", hash: "" },
      storage,
    ),
    null,
  );
  assertEquals(
    rememberReturnTo({ pathname: "/a", search: "", hash: "" }, null),
    null,
  );
  assertEquals(storage.entries.size, 0);

  const failing = {
    setItem() {
      throw new DOMException("quota", "QuotaExceededError");
    },
  };
  assertEquals(
    rememberReturnTo({ pathname: "/a", search: "", hash: "" }, failing),
    null,
  );
});

test("consumeReturnTo reads a stored target exactly once", () => {
  const storage = recordingStorage();
  storage.entries.set(AUTH_RETURN_TO_KEY, "/settings/appearance?tab=theme");
  assertEquals(consumeReturnTo(storage), "/settings/appearance?tab=theme");
  assertEquals(storage.entries.has(AUTH_RETURN_TO_KEY), false);
  assertEquals(consumeReturnTo(storage), null);
});

test("consumeReturnTo refuses a protocol-relative target and still clears it", () => {
  const storage = recordingStorage();
  storage.entries.set(AUTH_RETURN_TO_KEY, "//evil.example");
  assertEquals(consumeReturnTo(storage), null);
  assertEquals(storage.entries.has(AUTH_RETURN_TO_KEY), false);
});

test("consumeReturnTo tolerates an empty or unavailable storage", () => {
  const storage = recordingStorage();
  assertEquals(consumeReturnTo(storage), null);
  assertEquals(consumeReturnTo(null), null);

  const failing = {
    getItem() {
      throw new DOMException("unavailable", "SecurityError");
    },
    removeItem() {},
  };
  assertEquals(consumeReturnTo(failing), null);
});

test("consumeReturnTo refuses an absolute cross-origin target and still clears it", () => {
  const storage = recordingStorage();
  storage.entries.set(AUTH_RETURN_TO_KEY, "https://evil.example/x");
  assertEquals(consumeReturnTo(storage), null);
  assertEquals(storage.entries.has(AUTH_RETURN_TO_KEY), false);
});

test("the WHATWG backslash-as-slash trick is refused by remember and consume", () => {
  const storage = recordingStorage();
  assertEquals(
    rememberReturnTo(
      { pathname: "/\\evil.example", search: "", hash: "" },
      storage,
    ),
    null,
  );
  assertEquals(storage.entries.size, 0);

  storage.entries.set(AUTH_RETURN_TO_KEY, "/\\evil.example");
  assertEquals(consumeReturnTo(storage), null);
  assertEquals(storage.entries.has(AUTH_RETURN_TO_KEY), false);
});

test("postSignInDestination lets a public deep link win over the organization chooser", () => {
  const publicReturnTo = recordingStorage();
  publicReturnTo.entries.set(AUTH_RETURN_TO_KEY, "/invitations/abc-123");
  assertEquals(
    postSignInDestination({ outcome: "choose", storage: publicReturnTo }),
    "/invitations/abc-123",
  );
  assertEquals(publicReturnTo.entries.has(AUTH_RETURN_TO_KEY), false);

  const protectedReturnTo = recordingStorage();
  protectedReturnTo.entries.set(
    AUTH_RETURN_TO_KEY,
    "/settings/appearance?tab=theme",
  );
  assertEquals(
    postSignInDestination({ outcome: "choose", storage: protectedReturnTo }),
    "/organizations",
  );
  assertEquals(
    protectedReturnTo.entries.get(AUTH_RETURN_TO_KEY),
    "/settings/appearance?tab=theme",
  );

  const selected = recordingStorage();
  selected.entries.set(AUTH_RETURN_TO_KEY, "/settings/appearance");
  assertEquals(
    postSignInDestination({ outcome: "selected", storage: selected }),
    "/settings/appearance",
  );
  assertEquals(selected.entries.has(AUTH_RETURN_TO_KEY), false);
});

test("only the exact desktop sign-in question is a return that leaves the app", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assertEquals(
    isDesktopSignInReturn(`/api/desktop/sign-in?request=${id}`),
    true,
  );
  for (
    const target of [
      `/api/desktop/sign-in?request=${id}&next=//evil.example`,
      `/api/desktop/sign-in?request=${id}#x`,
      "/api/desktop/sign-in?request=not-a-uuid",
      `//evil.example/api/desktop/sign-in?request=${id}`,
      `https://evil.example/api/desktop/sign-in?request=${id}`,
      `/api/desktop/sign-in/../../v1?request=${id}`,
      `/api/other?request=${id}`,
    ]
  ) assertEquals(isDesktopSignInReturn(target), false, target);
});

test("a stored desktop sign-in question wins after sign-in, even before an organization is chosen", () => {
  const storage = recordingStorage();
  const target =
    "/api/desktop/sign-in?request=0f8fad5b-d9cb-469f-a165-70867728950e";
  storage.setItem(AUTH_RETURN_TO_KEY, target);
  assertEquals(postSignInDestination({ outcome: "choose", storage }), target);
  assertEquals(storage.entries.has(AUTH_RETURN_TO_KEY), false);
});

test("signedInLanding sends a signed-in person to their deep link or New task", () => {
  const storage = recordingStorage();
  assertEquals(signedInLanding(storage), SIGNED_IN_HOME);
  storage.setItem(AUTH_RETURN_TO_KEY, "/library?tab=skills");
  assertEquals(signedInLanding(storage), "/library?tab=skills");
  assertEquals(storage.entries.get(AUTH_RETURN_TO_KEY), "/library?tab=skills");
  storage.setItem(AUTH_RETURN_TO_KEY, "/sign-in/two-factor");
  assertEquals(signedInLanding(storage), SIGNED_IN_HOME);
  storage.setItem(AUTH_RETURN_TO_KEY, "/organizations");
  assertEquals(signedInLanding(storage), SIGNED_IN_HOME);
  storage.setItem(AUTH_RETURN_TO_KEY, "//elsewhere.example/x");
  assertEquals(signedInLanding(storage), SIGNED_IN_HOME);
});

test("signedInExit leaves the app with a full page load for a stored desktop sign-in question", () => {
  const storage = recordingStorage();
  const target =
    "/api/desktop/sign-in?request=0b5f3c1e-7a2d-4e8b-9c6f-1d2e3f4a5b6c";
  storage.setItem(AUTH_RETURN_TO_KEY, target);
  assertEquals(signedInExit(storage), { href: target, reloadDocument: true });
  assertEquals(storage.entries.has(AUTH_RETURN_TO_KEY), false);
  storage.setItem(AUTH_RETURN_TO_KEY, "/library?tab=skills");
  assertEquals(signedInExit(storage), {
    href: "/library?tab=skills",
    reloadDocument: false,
  });
  assertEquals(storage.entries.get(AUTH_RETURN_TO_KEY), "/library?tab=skills");
});
