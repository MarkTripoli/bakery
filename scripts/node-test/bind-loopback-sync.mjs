import { isIPv6 } from "node:net";
import { NotCapable } from "./lane-guards.mjs";
import { netRefusal } from "./lane-grants.mjs";

const { TCP, constants } = process.binding("tcp_wrap");
const ERRNO_CODES = {
  [-98]: "EADDRINUSE",
  [-99]: "EADDRNOTAVAIL",
  [-13]: "EACCES",
};

function bindFailure(syscall, errno) {
  const code = ERRNO_CODES[errno] ?? "E" + errno;
  return Object.assign(new Error(syscall + " " + code), {
    code,
    errno,
    syscall,
  });
}

export function bindAndReleaseSync(hostname, port) {
  const refusal = netRefusal();
  if (refusal !== undefined) throw new NotCapable(refusal);
  const handle = new TCP(constants.SERVER);
  try {
    const bound = isIPv6(hostname)
      ? handle.bind6(hostname, port, 0)
      : handle.bind(hostname, port);
    if (bound !== 0) throw bindFailure("bind", bound);
    const listening = handle.listen(1);
    if (listening !== 0) throw bindFailure("listen", listening);
  } finally {
    handle.close();
  }
}
