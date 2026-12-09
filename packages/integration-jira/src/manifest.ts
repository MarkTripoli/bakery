import type { ProviderManifest } from "@bakery/integration-sdk/provider";

export const jiraProviderManifest = {
  slug: "jira",
  integrationId: "bakery.jira",
  providerUuid: "fc820b79-684c-59ce-8449-918d1cdcebcc",
  nameKey: "integrations.jira.name",
  families: [],
  appRegistration: null,
  connect: {
    kind: "api-token",
    fields: [
      {
        id: "site",
        labelKey: "integrations.jira.fields.site",
        secret: false,
        format: "https-origin",
      },
      {
        id: "email",
        labelKey: "integrations.jira.fields.email",
        secret: false,
        format: "email",
      },
      {
        id: "api_token",
        labelKey: "integrations.jira.fields.api_token",
        secret: true,
        format: "text",
      },
    ],
  },
  ingress: null,
  resourceKinds: [],
} as const satisfies ProviderManifest;
