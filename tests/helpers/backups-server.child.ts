import process from "node:process";
import { authTestOrigin } from "./auth.ts";
import { openBackupSettingsFixture } from "./backup-settings.ts";
import { serveFetch } from "./fetch-server.ts";

const backupName = "20261121T030000Z-0b6c1f7e";
const o = await openBackupSettingsFixture();
const releaseHold = () =>
  o.f.pgDatabase.query("delete from bakery.installation_restores");
await releaseHold();

async function control(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/probe") {
    const response = await o.admin("GET", url.searchParams.get("path") ?? "/");
    const text = await response.text();
    return Response.json({
      status: response.status,
      body: text.length > 0 ? JSON.parse(text) : null,
    });
  }
  if (request.method === "POST" && url.pathname === "/restore") {
    await o.f.pgDatabase.query(
      `insert into bakery.installation_restores
         (id, backup_name, effects_held, attempts_quarantined,
          jobs_awaiting_reconciliation, workers_revoked)
       values ($1, $2, 3, 2, 2, 1)`,
      [crypto.randomUUID(), backupName],
    );
    return Response.json({ backupName });
  }
  return Response.json({ error: "not found" }, { status: 404 });
}

const api = await serveFetch(
  { hostname: "127.0.0.1", port: 0 },
  (request, info) => o.f.app.fetch(request, { remoteAddr: info.remoteAddr }),
);
const controller = await serveFetch(
  { hostname: "127.0.0.1", port: 0 },
  control,
);
console.log(JSON.stringify({
  apiUrl: `http://127.0.0.1:${api.port}`,
  controlUrl: `http://127.0.0.1:${controller.port}`,
  publicOrigin: authTestOrigin,
  adminCookie: o.f.adminCookie,
  developerCookie: o.f.developerCookie,
  organizationId: o.f.organizationId,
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
  try {
    await releaseHold();
  } finally {
    await o.finish();
  }
}
