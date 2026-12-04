import { assertEquals } from "@std/assert";
import { isOwnFolder } from "../../apps/web/src/pages/files/files-state.ts";

Deno.test("only a person's own top folder is named as theirs, however the server parents it (#446)", () => {
  const personal = (path: string, kind: "folder" | "file" = "folder") =>
    isOwnFolder({ path, kind, policy: "personal" });
  assertEquals(personal("/users/4f5170e2-d899-442f-ac73-5a4a5c1f5ebd"), true);
  assertEquals(personal("/users/me/drafts"), false);
  assertEquals(personal("/users/me/notes.md", "file"), false);
  assertEquals(personal("/users"), false);
  assertEquals(
    isOwnFolder({ path: "/shared/team", kind: "folder", policy: "working" }),
    false,
  );
});
