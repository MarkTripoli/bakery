import process from "node:process";
import { main } from "./process-main.ts";
import { RELEASE_CONFIG } from "./release-config.ts";

process.exit(await main(process.argv.slice(2), RELEASE_CONFIG));
