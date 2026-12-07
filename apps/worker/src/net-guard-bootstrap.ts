import {
  installNetGuard,
  NET_ALLOW_ENVIRONMENT_NAME,
  parseNetAllowlist,
} from "./net-guard.ts";
import {
  installProcessGuard,
  parseRunAllowlist,
  RUN_ALLOW_ENVIRONMENT_NAME,
} from "./process-guard.ts";

installNetGuard(parseNetAllowlist(process.env[NET_ALLOW_ENVIRONMENT_NAME]));
installProcessGuard(parseRunAllowlist(process.env[RUN_ALLOW_ENVIRONMENT_NAME]));
