import { type Context } from "hono";
import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import {
  type SocketUpgrade,
  type UpgradeOptions,
  upgradeWebSocket as nodeUpgradeWebSocket,
} from "../../platform/http-serve.ts";
import { assertActiveLease, lockAttempt } from "./events.ts";
import {
  assertAttemptMutationSession,
  assertWorkerMutationSessionShape,
  type ExecutionRouteOptions,
  readAttemptId,
  sha256Hex,
  WORKER_PROTOCOL_HEADER,
  workerTransaction,
} from "./shared.ts";
import {
  PreviewTunnel,
  type PreviewTunnels,
  previewTunnels,
} from "../knowledge/previews/tunnel.ts";
import { TUNNEL_MAX_FRAME_BYTES } from "@bakery/contracts/preview-tunnel";

const HELLO_TIMEOUT_MS = 3_000;
const LEASE_RECHECK_MS = 15_000;
const POLICY = 1008;

const TunnelHello = z.object({
  t: z.literal("hello").describe("Marks the first frame of a preview tunnel."),
  authorization: z.string().min(1).max(4096).describe(
    "The worker credential as an Authorization header value.",
  ),
  protocolVersion: z.string().max(32).optional().describe(
    "The worker protocol version the worker speaks.",
  ),
  leaseToken: z.string().min(1).max(512).describe(
    "The lease token of the attempt that serves the preview.",
  ),
  fence: z.string().min(1).max(64).describe("The attempt's current fence."),
  workerSessionId: z.string().min(1).max(128).describe(
    "The worker session that holds the attempt.",
  ),
  workerSessionGeneration: z.string().regex(/^[0-9]{1,20}$/).describe(
    "The generation of that worker session.",
  ),
}).strict().describe(
  "First frame a worker sends on its preview tunnel to prove it holds the attempt.",
);

export type TunnelHello = z.infer<typeof TunnelHello>;

export type PreviewTunnelRouteOptions = ExecutionRouteOptions & {
  readonly tunnels?: PreviewTunnels;
  readonly upgradeWebSocket?: (
    request: Request,
    options: UpgradeOptions,
  ) => SocketUpgrade;
  readonly leaseRecheckMs?: number;
  readonly helloTimeoutMs?: number;
  readonly holdsAttempt?: (
    attemptId: string,
    hello: TunnelHello,
  ) => Promise<boolean>;
};

async function holdsAttempt(
  options: ExecutionRouteOptions,
  attemptId: string,
  hello: TunnelHello,
): Promise<boolean> {
  const headers = new Headers({ authorization: hello.authorization });
  if (hello.protocolVersion !== undefined) {
    headers.set(WORKER_PROTOCOL_HEADER, hello.protocolVersion);
  }
  const tokenHash = await sha256Hex(hello.leaseToken);
  try {
    await workerTransaction(
      options.database,
      headers,
      async (transaction, identity) => {
        assertWorkerMutationSessionShape(
          identity.host,
          hello.workerSessionId,
          hello.workerSessionGeneration,
        );
        const attempt = await lockAttempt(transaction, identity, attemptId);
        assertAttemptMutationSession(
          identity.host,
          attempt,
          hello.workerSessionId,
          hello.workerSessionGeneration,
        );
        assertActiveLease(attempt, identity, tokenHash, hello.fence);
        await transaction.query(
          `update bakery.job_attempts set preview_tunnel_at = now()
            where organization_id = $1 and id = $2
              and preview_tunnel_at is null`,
          [identity.host.organization_id, attempt.id],
        );
      },
    );
    return true;
  } catch (error) {
    if (error instanceof StandardError) return false;
    throw error;
  }
}

function readHello(data: unknown): TunnelHello | null {
  if (typeof data !== "string" || data.length > 8192) return null;
  try {
    const parsed = TunnelHello.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : null;
  } catch (_error) {
    return null;
  }
}

function asBytes(data: unknown): string | Uint8Array | null {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

export function workerPreviewTunnelRoute(
  context: Context,
  options: PreviewTunnelRouteOptions,
): Response {
  const attemptId = readAttemptId(context);
  const request = context.req.raw;
  if (
    request.method !== "GET" ||
    request.headers.get("upgrade")?.toLowerCase() !== "websocket"
  ) {
    throw new StandardError({ code: "MALFORMED_REQUEST" });
  }
  const tunnels = options.tunnels ?? previewTunnels;
  const recheckMs = options.leaseRecheckMs ?? LEASE_RECHECK_MS;
  const upgrade = options.upgradeWebSocket ?? nodeUpgradeWebSocket;
  const { socket, response } = upgrade(request, {
    maxPayload: TUNNEL_MAX_FRAME_BYTES,
  });
  socket.binaryType = "arraybuffer";

  let tunnel: PreviewTunnel | null = null;
  let checking = false;
  let recheck: ReturnType<typeof setInterval> | undefined;
  const refuse = () => {
    try {
      socket.close(POLICY, "preview tunnel refused");
    } catch (_error) {
      return;
    }
  };
  const helloTimer = setTimeout(
    refuse,
    options.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
  );
  const holds = options.holdsAttempt ??
    ((id: string, hello: TunnelHello) => holdsAttempt(options, id, hello));

  socket.onmessage = async (event) => {
    if (tunnel !== null) {
      const data = asBytes(event.data);
      if (data === null || !tunnel.receive(data)) {
        tunnel.close(POLICY, "malformed frame");
      }
      return;
    }
    if (checking) return refuse();
    checking = true;
    const hello = readHello(event.data);
    clearTimeout(helloTimer);
    if (hello === null) return refuse();
    let allowed: boolean;
    try {
      allowed = await holds(attemptId, hello);
    } catch (_error) {
      allowed = false;
    }
    if (!allowed || socket.readyState !== WebSocket.OPEN) return refuse();
    const opened = new PreviewTunnel(attemptId, {
      send: (data) => socket.send(data),
      close: (code, reason) => socket.close(code, reason),
      get bufferedAmount() {
        return socket.bufferedAmount;
      },
    });
    tunnel = opened;
    tunnels.attach(opened);
    socket.send(JSON.stringify({ t: "ready" }));
    let rechecking = false;
    recheck = setInterval(async () => {
      if (rechecking) return;
      rechecking = true;
      try {
        if (!await holds(attemptId, hello)) {
          opened.close(POLICY, "lease ended");
        }
      } catch (_error) {
        opened.close(1011, "");
      } finally {
        rechecking = false;
      }
    }, recheckMs);
  };
  socket.onclose = () => {
    clearTimeout(helloTimer);
    clearInterval(recheck);
    if (tunnel !== null) {
      tunnels.detach(tunnel);
      tunnel.close();
    }
  };
  return response;
}
