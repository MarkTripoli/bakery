import { assertEquals } from "@std/assert";
import {
  isOwnFolder,
  kindText,
  searchPlace,
} from "../../apps/web/src/pages/files/files-state.ts";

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

Deno.test("a search hit's folder reads as the breadcrumb does, never as a person's id (#446)", () => {
  const place = (path: string, folderNames: string[]) =>
    searchPlace({ path, folderNames }, (key) => key);
  const person = "4f5170e2-d899-442f-ac73-5a4a5c1f5ebd";
  assertEquals(
    place(`/users/${person}/uploads/a.txt`, ["users", person, "uploads"]),
    "files.root.yoursName / uploads",
  );
  assertEquals(
    place(`/users/${person}/a.txt`, ["users", person]),
    "files.root.yoursName",
  );
  assertEquals(
    place("/projects/web/artifacts/fix-login-1a2b3c4d/plan.md", [
      "projects",
      "web",
      "artifacts",
      "Fix the login redirect",
    ]),
    "files.root.name.projects / web / artifacts / Fix the login redirect",
  );
  assertEquals(place("/notes.txt", []), "files.breadcrumb.root");
});

Deno.test("a stored kind reads as a label, never as its stored id (#446)", () => {
  const read = (kind: string) => kindText(kind, (key) => key);
  assertEquals(read("attachment"), "files.kind.artifact.attachment");
  assertEquals(read("workflow"), "files.library.kind.workflow");
  assertEquals(read("research-questions"), "Research-questions");
});
