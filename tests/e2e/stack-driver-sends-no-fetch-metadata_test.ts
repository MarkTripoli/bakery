import { createServer, type IncomingHttpHeaders } from "node:http";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { driverFor } from "./helpers/stack-driver.ts";

test("the stack driver sends only the request's headers and follows no redirect", async () => {
  const seen: IncomingHttpHeaders[] = [];
  const server = createServer((request, response) => {
    seen.push(request.headers);
    response.writeHead(302, [
      "location",
      "/next",
      "set-cookie",
      "first=1",
      "set-cookie",
      "second=2",
    ]);
    response.end("moved");
  });
  await new Promise<void>((listening) =>
    server.listen(0, "127.0.0.1", listening)
  );
  try {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("no port");
    }
    const origin = `http://127.0.0.1:${address.port}`;
    const response = await driverFor(origin).app.fetch(
      new Request("http://product.test/authorize", {
        headers: { cookie: "session=1", origin: "http://product.test" },
      }),
    );
    assertEquals(response.status, 302);
    assertEquals(response.headers.get("location"), "/next");
    assertEquals(response.headers.getSetCookie(), ["first=1", "second=2"]);
    assertEquals(await response.text(), "moved");
    assertEquals(seen.length, 1);
    assertEquals(seen[0]["sec-fetch-mode"], undefined);
    assertEquals(seen[0].origin, origin);
    assertEquals(seen[0].cookie, "session=1");
  } finally {
    server.close();
  }
});
