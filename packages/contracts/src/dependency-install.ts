const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["pnpm", "npm", "yarn"]);
const INSTALL_COMMANDS: ReadonlySet<string> = new Set(["install", "i", "ci"]);

function basename(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

export function isDependencyInstall(argv: readonly string[]): boolean {
  const rest = argv.length > 0 && basename(argv[0]!) === "corepack"
    ? argv.slice(1)
    : argv;
  const manager = rest[0];
  if (manager === undefined || !PACKAGE_MANAGERS.has(basename(manager))) {
    return false;
  }
  const command = rest.slice(1).find((part) => !part.startsWith("-"));
  return command === undefined
    ? basename(manager) === "yarn"
    : INSTALL_COMMANDS.has(command);
}
