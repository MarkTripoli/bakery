import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { rewriteSsoRegistrationResponse } from "../../apps/server/src/modules/auth/transport/http/routes.ts";

const REGISTER = "/api/auth/sso/register";

test("an issuer that refuses the connection keeps its discovery code and is a client refusal", () => {
  const body = {
    code: "discovery_unexpected_error",
    message: "Unexpected discovery error",
  };
  assertEquals(rewriteSsoRegistrationResponse(REGISTER, 502, body), {
    status: 400,
    body,
  });
});

test("every discovery failure on registration is passed through, not collapsed", () => {
  for (
    const code of [
      "discovery_timeout",
      "discovery_not_found",
      "discovery_invalid_json",
      "discovery_unexpected_error",
    ]
  ) {
    const body = { code, message: code };
    assertEquals(
      rewriteSsoRegistrationResponse(REGISTER, 500, body),
      { status: 400, body },
      code,
    );
  }
});

test("other server faults and other paths still collapse", () => {
  const cases = [
    { name: "no code", path: REGISTER, status: 502, body: {} },
    {
      name: "an unrelated code",
      path: REGISTER,
      status: 500,
      body: { code: "INTERNAL_SERVER_ERROR" },
    },
    { name: "no body", path: REGISTER, status: 502, body: undefined },
    {
      name: "another path",
      path: "/api/auth/sso/providers",
      status: 502,
      body: { code: "discovery_timeout" },
    },
    {
      name: "an answer below 500",
      path: REGISTER,
      status: 400,
      body: { code: "discovery_not_found" },
    },
  ];
  for (const { name, path, status, body } of cases) {
    assertEquals(
      rewriteSsoRegistrationResponse(path, status, body),
      undefined,
      name,
    );
  }
});
