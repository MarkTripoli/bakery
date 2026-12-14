import { commandOutput } from "./command-output.ts";
import { serveFetch } from "./fetch-server.ts";

const GIT_HTTP_BACKEND = "/usr/lib/git-core/git-http-backend";

export type ServedGitRepositories = Readonly<{
  origin: string;
  authorizations: readonly (string | null)[];
  close(): Promise<void>;
}>;

async function backendResponse(
  root: string,
  request: Request,
  url: URL,
): Promise<Response> {
  const output = await commandOutput(GIT_HTTP_BACKEND, {
    clearEnv: true,
    input: new Uint8Array(await request.arrayBuffer()),
    env: {
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: decodeURIComponent(url.pathname),
      REQUEST_METHOD: request.method,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: request.headers.get("content-type") ?? "",
      CONTENT_LENGTH: request.headers.get("content-length") ?? "",
      REMOTE_ADDR: "127.0.0.1",
      SERVER_PROTOCOL: "HTTP/1.1",
      HTTP_GIT_PROTOCOL: request.headers.get("git-protocol") ?? "",
    },
  });
  if (!output.success) return new Response(null, { status: 500 });
  const text = new TextDecoder("latin1").decode(output.stdout);
  const separator = text.includes("\r\n\r\n") ? "\r\n\r\n" : "\n\n";
  const boundary = text.indexOf(separator);
  if (boundary < 0) return new Response(null, { status: 500 });
  const headerText = text.slice(0, boundary);
  const headers = new Headers();
  let status = 200;
  for (const line of headerText.split(/\r?\n/)) {
    const index = line.indexOf(":");
    if (index < 1) continue;
    const name = line.slice(0, index);
    const value = line.slice(index + 1).trim();
    if (name.toLowerCase() === "status") status = Number(value.slice(0, 3));
    else headers.append(name, value);
  }
  const bodyStart = new TextEncoder().encode(headerText + separator).byteLength;
  return new Response(output.stdout.slice(bodyStart), { status, headers });
}

async function serveRepositories(
  root: string,
  accepts: (authorization: string | null) => boolean,
  refusal: ResponseInit,
): Promise<ServedGitRepositories> {
  const authorizations: (string | null)[] = [];
  const server = await serveFetch(
    {},
    async (request) => {
      const authorization = request.headers.get("authorization");
      authorizations.push(authorization);
      if (!accepts(authorization)) {
        await request.body?.cancel();
        return new Response(null, refusal);
      }
      return await backendResponse(root, request, new URL(request.url));
    },
  );
  return {
    origin: `http://127.0.0.1:${server.port}`,
    authorizations,
    close: () => server.shutdown(),
  };
}

export async function serveChallengedGitRepositories(
  root: string,
  accepts: (authorization: string) => boolean,
): Promise<ServedGitRepositories> {
  return await serveRepositories(
    root,
    (authorization) => authorization !== null && accepts(authorization),
    { status: 401, headers: { "www-authenticate": 'Basic realm="git"' } },
  );
}

export async function serveGitRepositories(
  root: string,
  requiredAuthorization: string | null,
): Promise<ServedGitRepositories> {
  return await serveRepositories(
    root,
    (authorization) => authorization === requiredAuthorization,
    { status: 404 },
  );
}
