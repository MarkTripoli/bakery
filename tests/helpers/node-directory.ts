import { existsSync } from "node:fs";
import { join } from "node:path";

export const nodeDirectory: string = (process.env.PATH ?? "")
  .split(":")
  .find((directory) =>
    directory !== "" && existsSync(join(directory, "node"))
  ) ??
  "/usr/bin";
