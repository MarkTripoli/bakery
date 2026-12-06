import {
  LARGE_INPUT_TOOL_DESCRIPTION,
  LARGE_INPUT_TOOL_NAME,
  LARGE_INPUT_TOOL_SCHEMA,
} from "./large-inputs.ts";

export const PI_LARGE_INPUT_EXTENSION_FILE = "bakery-input-read.ts";
export const PI_GATEWAY_URL_VARIABLE = "BAKERY_TOOL_GATEWAY_URL";
export const PI_GATEWAY_TOKEN_VARIABLE = "BAKERY_TOOL_GATEWAY_TOKEN";

export function piLargeInputExtension(): string {
  return `const tool = ${
    JSON.stringify({
      name: LARGE_INPUT_TOOL_NAME,
      label: "Read a large input",
      description: LARGE_INPUT_TOOL_DESCRIPTION,
      parameters: LARGE_INPUT_TOOL_SCHEMA,
    })
  };

const unreadable = (detail) => ({
  content: [{ type: "text", text: "The input could not be read: " + detail }],
  details: {},
  isError: true,
});

export default function (pi) {
  pi.registerTool({
    ...tool,
    async execute(_id, params, signal) {
      let response;
      try {
        response = await fetch(process.env.${PI_GATEWAY_URL_VARIABLE}, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + process.env.${PI_GATEWAY_TOKEN_VARIABLE},
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: tool.name, arguments: params },
          }),
          signal,
        });
      } catch {
        return unreadable("the gateway did not answer.");
      }
      if (!response.ok) return unreadable("the gateway refused the read.");
      const answer = await response.json().catch(() => null);
      const result = answer && answer.result;
      if (!result || !Array.isArray(result.content)) {
        return unreadable("the gateway answered with no content.");
      }
      return {
        content: result.content.filter((item) => item && item.type === "text"),
        details: {},
        isError: result.isError === true,
      };
    },
  });
}
`;
}
