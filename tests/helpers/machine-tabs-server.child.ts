import process from "node:process";
import { authTestOrigin } from "./auth.ts";
import {
  closeWorkerFixture,
  openWorkerFixture,
  registeredWorker,
  workerRequest,
} from "./worker-execution.ts";

const f = await openWorkerFixture();
const machine = await registeredWorker(f, { name: "build-box" });
const workerHostId = machine.registration.workerHostId;

const heartbeat = async () => {
  const response = await workerRequest(
    f,
    machine.credential,
    "/v1/worker/heartbeat",
    {
      workerHostId,
      observedAt: new Date().toISOString(),
      load: 0,
      activeAttemptIds: [],
      ackCommandIds: [],
      rejectedCommandIds: [],
    },
    { idempotencyKey: crypto.randomUUID() },
  );
  if (!response.ok) {
    console.error(`heartbeat ${response.status} ${await response.text()}`);
  }
};
let beating = heartbeat();
const beat = setInterval(() => {
  beating = beating.then(heartbeat);
}, 5_000);

async function control(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/probe") {
    const response = await f.app.fetch(
      new Request(`${authTestOrigin}${url.searchParams.get("path") ?? "/"}`, {
        headers: {
          cookie: f.adminCookie,
          "Bakery-Organization-Id": f.organizationId,
        },
      }),
    );
    const text = await response.text();
    return Response.json({
      status: response.status,
      body: text.length > 0 ? JSON.parse(text) : null,
    });
  }
  return Response.json({ error: "not found" }, { status: 404 });
}

const api = Deno.serve(
  { hostname: "127.0.0.1", port: 0, onListen: () => {} },
  (request) => f.app.fetch(request),
);
const controller = Deno.serve(
  { hostname: "127.0.0.1", port: 0, onListen: () => {} },
  control,
);
console.log(JSON.stringify({
  apiUrl: `http://127.0.0.1:${api.addr.port}`,
  controlUrl: `http://127.0.0.1:${controller.addr.port}`,
  publicOrigin: authTestOrigin,
  adminCookie: f.adminCookie,
  developerCookie: f.adminCookie,
  organizationId: f.organizationId,
  workerHostId,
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
  clearInterval(beat);
  await beating;
  await api.shutdown();
  await controller.shutdown();
  await closeWorkerFixture(f);
}
