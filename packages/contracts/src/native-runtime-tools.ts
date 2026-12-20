export const NATIVE_RUNTIME_DEPENDENCY_TOOL = "/usr/bin/ldd";

export const NATIVE_RUNTIME_TOOL_EXECUTABLES = [
  "/bin/sh",
  "/usr/bin/git",
  "/usr/bin/node",
  "/usr/bin/true",
] as const;

export const NATIVE_RUNTIME_FIXED_TOOL_EXECUTABLES: readonly string[] =
  NATIVE_RUNTIME_TOOL_EXECUTABLES.filter((path) => path !== "/usr/bin/node");

export const NATIVE_NETWORK_TOOL = "/usr/bin/ip";

export const NATIVE_RUNTIME_REQUIRED_EXECUTABLES: readonly string[] = [
  NATIVE_RUNTIME_DEPENDENCY_TOOL,
  ...NATIVE_RUNTIME_TOOL_EXECUTABLES,
  NATIVE_NETWORK_TOOL,
];
