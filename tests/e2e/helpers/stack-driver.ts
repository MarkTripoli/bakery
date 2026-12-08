import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";

const bodyless = new Set([204, 205, 304]);

export function driverFor(origin: string) {
  return {
    app: {
      fetch: async (request: Request): Promise<Response> => {
        const url = new URL(request.url);
        const target = new URL(origin);
        url.protocol = target.protocol;
        url.host = target.host;
        const headers = new Headers(request.headers);
        if (headers.has("origin")) headers.set("origin", origin);
        const body = new Uint8Array(await request.clone().arrayBuffer());
        return await new Promise<Response>((resolve, reject) => {
          const sent = httpRequest(url, {
            method: request.method,
            headers: Object.fromEntries(headers),
          }, (received) => {
            const status = received.statusCode ?? 0;
            const answered = new Headers();
            for (let at = 0; at < received.rawHeaders.length; at += 2) {
              answered.append(
                received.rawHeaders[at],
                received.rawHeaders[at + 1],
              );
            }
            if (bodyless.has(status)) received.resume();
            resolve(
              new Response(
                bodyless.has(status)
                  ? null
                  : Readable.toWeb(received) as ReadableStream<Uint8Array>,
                { status, headers: answered },
              ),
            );
          });
          sent.on("error", reject);
          sent.end(body);
        });
      },
    },
  };
}
