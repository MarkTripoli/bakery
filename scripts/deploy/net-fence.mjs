import net from "node:net";

const allowed = (process.env.BAKERY_NET_ALLOW ?? "")
  .split(",")
  .map((entry) => entry.trim().toLowerCase().replace(/^\[|\]$/g, ""))
  .filter((entry) => entry.length > 0);

function hostAllowed(host) {
  const name = String(host).toLowerCase().replace(/^\[|\]$/g, "");
  return allowed.some((entry) =>
    entry.startsWith("*.")
      ? name.endsWith(entry.slice(1)) && name.length > entry.length - 1
      : name === entry
  );
}

function target(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first !== null && typeof first === "object") {
    return first.path == null || first.path === ""
      ? { host: first.host ?? "localhost", port: first.port }
      : { path: first.path };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return { path: first };
  return {
    host: typeof args[1] === "string" ? args[1] : "localhost",
    port: first,
  };
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function fencedConnect(...args) {
  const to = target(args);
  if (!to.path && !hostAllowed(to.host)) {
    const error = new Error(
      `NET_FENCE_REFUSED: ${to.host}:${to.port} is not in BAKERY_NET_ALLOW`,
    );
    error.code = "NET_FENCE_REFUSED";
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return connect.apply(this, args);
};
