import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { commandOutput } from "../helpers/command-output.ts";
import { serveFetch } from "../helpers/fetch-server.ts";

test(
  "production GitHub client strips authorization across a real local redirect",
  async () => {
    const apiAuthorizations: (string | null)[] = [];
    const cdnAuthorizations: (string | null)[] = [];
    const root = await mkdtemp(join(tmpdir(), "release-evidence-"));
    const script = `${root}/redirect-probe.ts`;
    const moduleUrl = new URL(
      "../../scripts/ci/release-evidence.ts",
      import.meta.url,
    ).href;
    const cdn = await serveFetch(
      { hostname: "127.0.0.1", port: 0 },
      (request) => {
        // Only the expected path is recorded: these servers listen on
        // random loopback ports a parallel test may also probe.
        if (new URL(request.url).pathname === "/private-asset.zip") {
          cdnAuthorizations.push(request.headers.get("authorization"));
          return new Response("private archive");
        }
        return new Response("not found", { status: 404 });
      },
    );
    const cdnOrigin = `http://127.0.0.1:${cdn.port}`;
    const api = await serveFetch(
      { hostname: "127.0.0.1", port: 0 },
      (request) => {
        if (
          new URL(request.url).pathname ===
            "/repos/owner/repo/releases/assets/581594789"
        ) {
          apiAuthorizations.push(request.headers.get("authorization"));
          return Response.redirect(`${cdnOrigin}/private-asset.zip`, 302);
        }
        return new Response("not found", { status: 404 });
      },
    );
    const apiOrigin = `http://127.0.0.1:${api.port}`;
    await writeFile(
      script,
      `
import { githubApiFromEnv } from ${JSON.stringify(moduleUrl)};
const response = await githubApiFromEnv({
  apiOrigin: process.env.API_ORIGIN ?? "",
}).request("/releases/assets/581594789");
if (!response.ok || await response.text() !== "private archive") {
  throw new Error("redirect retrieval returned the wrong archive");
}
`,
    );
    try {
      const fetched = await commandOutput("node", {
        args: ["--experimental-transform-types", "--no-warnings", script],
        clearEnv: true,
        env: {
          PATH: process.env.PATH ?? "",
          GITHUB_TOKEN: "token",
          GITHUB_REPOSITORY: "owner/repo",
          API_ORIGIN: apiOrigin,
        },
      });
      assertEquals(
        fetched.success,
        true,
        new TextDecoder().decode(fetched.stderr),
      );
      assertEquals(apiAuthorizations, ["Bearer token"]);
      assertEquals(cdnAuthorizations, [null]);
    } finally {
      await api.shutdown();
      await cdn.shutdown();
      await rm(root, { recursive: true });
    }
  },
);
