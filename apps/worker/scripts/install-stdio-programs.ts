import {
  readStdioProgramInstall,
  readWorkerEnvironment,
} from "../src/config.ts";
import { installStdioPrograms } from "../src/stdio-mcp.ts";

await installStdioPrograms(readStdioProgramInstall(readWorkerEnvironment()));
