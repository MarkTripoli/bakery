import {
  type HttpServer,
  serve,
} from "../../apps/server/src/platform/http-serve.ts";

export type ServedApp = HttpServer;

export function serveApp(
  app: Readonly<{ fetch(request: Request): Response | Promise<Response> }>,
): Promise<ServedApp> {
  return serve(
    { hostname: "127.0.0.1", port: 0 },
    (request) => app.fetch(request),
  );
}
