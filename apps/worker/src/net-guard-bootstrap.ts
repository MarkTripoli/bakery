import {
  installNetGuard,
  NET_ALLOW_ENVIRONMENT_NAME,
  parseNetAllowlist,
} from "./net-guard.ts";

installNetGuard(parseNetAllowlist(process.env[NET_ALLOW_ENVIRONMENT_NAME]));
