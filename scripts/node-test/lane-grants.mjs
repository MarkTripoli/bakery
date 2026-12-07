import { parseAllowRun, spawnRefusal } from "./spawn-allow.mjs";

const NET_REFUSAL = "Requires net access, run again with the --allow-net flag";

export function netRefusal(environment = process.env) {
  return environment.BAKERY_TEST_ALLOW_NET === "(none)"
    ? NET_REFUSAL
    : undefined;
}

export function isLocalIpc(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === "string") return Number.isNaN(Number(first));
  return typeof first === "object" && first !== null &&
    typeof first.path === "string";
}

export function permissionState(descriptor, environment = process.env) {
  if (descriptor.name === "net") {
    return netRefusal(environment) === undefined ? "granted" : "prompt";
  }
  if (descriptor.name !== "run") return "granted";
  if (descriptor.command === undefined) {
    return parseAllowRun(environment.BAKERY_TEST_ALLOW_RUN).kind === "any"
      ? "granted"
      : "prompt";
  }
  return spawnRefusal(descriptor.command, environment) === undefined
    ? "granted"
    : "prompt";
}
