import { tmpdir } from "node:os";

const UNIX_SOCKET_SAFE_ROOT_LENGTH = 32;

export function shortTempRoot(): string {
  const root = tmpdir();
  return root.length <= UNIX_SOCKET_SAFE_ROOT_LENGTH ? root : "/tmp";
}
