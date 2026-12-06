import {
  type HttpServer,
  serve,
} from "../../apps/server/src/platform/http-serve.ts";

export type ServedApp = HttpServer;

export function serveApp(
  app: Readonly<{ fetch(request: Request): Response | Promise<Response> }>,
  port = 0,
): Promise<ServedApp> {
  return serve(
    { hostname: "127.0.0.1", port },
    (request) => app.fetch(request),
  );
}
