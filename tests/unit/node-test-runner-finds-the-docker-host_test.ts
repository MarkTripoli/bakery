import { assertEquals } from "@std/assert";
import { resolveDockerHost } from "../../scripts/node-test/docker-host.mjs";

Deno.test("a configured DOCKER_HOST is kept and docker is not asked", () => {
  let asked = 0;
  const host = resolveDockerHost({
    DOCKER_HOST: " unix:///run/user/1001/docker.sock ",
  }, () => {
    asked++;
    return "unix:///var/run/docker.sock";
  });
  assertEquals(host, "unix:///run/user/1001/docker.sock");
  assertEquals(asked, 0);
});

Deno.test("with no DOCKER_HOST the docker context answers", () => {
  assertEquals(
    resolveDockerHost({}, () => "unix:///var/run/docker.sock"),
    "unix:///var/run/docker.sock",
  );
  assertEquals(
    resolveDockerHost(
      { DOCKER_HOST: "  " },
      () => "unix:///var/run/docker.sock",
    ),
    "unix:///var/run/docker.sock",
  );
});

Deno.test("with no DOCKER_HOST and no docker the host stays unset", () => {
  assertEquals(resolveDockerHost({}, () => undefined), undefined);
});
