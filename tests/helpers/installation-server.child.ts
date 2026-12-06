import process from "node:process";
import { authTestOrigin } from "./auth.ts";
import { call } from "./account-settings.ts";
import { openInstallationFixture } from "./installation-settings.ts";
import { serveFetch } from "./fetch-server.ts";

const f = await openInstallationFixture(true);

async function control(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/probe") {
    const cookie = url.searchParams.get("who") === "developer"
      ? f.developerCookie
      : f.adminCookie;
    const response = await call(
      f,
      "GET",
      url.searchParams.get("path") ?? "/",
      cookie,
      { headers: { "Bakery-Organization-Id": f.organizationId } },
    );
    const text = await response.text();
    const parsed = text.length > 0 ? JSON.parse(text) as { code?: string } : {};
    return Response.json({
      status: response.status,
      code: parsed.code ?? null,
      body: text.length > 0 ? parsed : null,
    });
  }
  if (request.method === "POST" && url.pathname === "/settings") {
    const patch = await request.json() as Record<string, string>;
    const current = await call(
      f,
      "GET",
      "/v1/installation/settings",
      f.adminCookie,
      { headers: { "Bakery-Organization-Id": f.organizationId } },
    ).then((response) => response.json()) as { version: number };
    const response = await call(
      f,
      "PATCH",
      "/v1/installation/settings",
      f.adminCookie,
      {
        body: patch,
        headers: {
          "Bakery-Organization-Id": f.organizationId,
          "If-Match": `"v${current.version}"`,
          "Idempotency-Key": crypto.randomUUID(),
        },
      },
    );
    return Response.json({ status: response.status });
  }
  return Response.json({ error: "not found" }, { status: 404 });
}

const api = await serveFetch(
  { hostname: "127.0.0.1", port: 0 },
  (request, info) => f.app.fetch(request, { remoteAddr: info.remoteAddr }),
);
const controller = await serveFetch(
  { hostname: "127.0.0.1", port: 0 },
  control,
);
console.log(JSON.stringify({
  apiUrl: `http://127.0.0.1:${api.port}`,
  controlUrl: `http://127.0.0.1:${controller.port}`,
  publicOrigin: authTestOrigin,
  adminCookie: f.adminCookie,
  developerCookie: f.developerCookie,
  organizationId: f.organizationId,
}));
const stop = Promise.withResolvers<void>();
process.once("SIGTERM", () => stop.resolve());
process.once("SIGINT", () => stop.resolve());
process.stdin.on("end", () => stop.resolve());
process.stdin.on("close", () => stop.resolve());
process.stdin.resume();
try {
  await stop.promise;
} finally {
  await api.shutdown();
  await controller.shutdown();
  await f.finish();
}
