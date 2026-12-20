import type { ProxyOptions } from "vite";

export const SERVER_PROXY_PATHS: readonly string[] = Object.freeze([
  "/health",
  "/livez",
  "/readyz",
  "/v1",
  "/api",
  "/mcp",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-authorization-server",
]);

export const SERVER_RESTART_RETRY_SECONDS = 5;

export type ProxyErrorTarget = {
  readonly headersSent?: boolean;
  readonly writableEnded?: boolean;
  writeHead?: (status: number, headers: Record<string, string>) => unknown;
  end?: (body?: string) => unknown;
  destroy?: () => unknown;
};

export function serverRestartingProblem(requestId: string) {
  return {
    type: "about:blank",
    title: "Bakery is restarting",
    status: 503,
    detail:
      `Bakery is restarting and cannot answer yet. Try again in ${SERVER_RESTART_RETRY_SECONDS} seconds.`,
    code: "DEPENDENCY_UNAVAILABLE",
    requestId,
    retryable: true,
    retryAfterSeconds: SERVER_RESTART_RETRY_SECONDS,
  };
}

export function answerServerUnavailable(
  target: ProxyErrorTarget,
  requestId: string = crypto.randomUUID(),
): void {
  if (
    typeof target.writeHead !== "function" || typeof target.end !== "function"
  ) {
    target.destroy?.();
    return;
  }
  if (target.writableEnded === true) return;
  if (target.headersSent === true) {
    target.end();
    return;
  }
  const body = JSON.stringify(serverRestartingProblem(requestId));
  target.writeHead(503, {
    "Content-Type": "application/problem+json",
    "Content-Length": String(new TextEncoder().encode(body).byteLength),
    "Retry-After": String(SERVER_RESTART_RETRY_SECONDS),
    "Cache-Control": "no-store",
  });
  target.end(body);
}

export function proxyConfiguration(
  target: string,
): Record<string, ProxyOptions> {
  return Object.fromEntries(
    SERVER_PROXY_PATHS.map((path) => [
      path,
      {
        target,
        ws: path === "/v1",
        configure: (proxy) => {
          proxy.on("error", (_error, _request, response) => {
            answerServerUnavailable(response as ProxyErrorTarget);
          });
        },
      },
    ]),
  );
}
