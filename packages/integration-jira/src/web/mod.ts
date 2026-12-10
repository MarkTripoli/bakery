import { defineWebProvider } from "@bakery/integration-sdk/web";
import { jiraProviderManifest } from "../manifest.ts";

export const jiraWebProvider = defineWebProvider({
  manifest: jiraProviderManifest,
  ConnectStep: undefined,
  connectAvailable: true,
  describePermission: (permission, level) =>
    level === "write"
      ? { key: "integrations.jira.permission.write" }
      : level === "read"
      ? { key: "integrations.jira.permission.read" }
      : {
        key: "integrations.jira.permission.other",
        arguments: { scope: permission },
      },
});
