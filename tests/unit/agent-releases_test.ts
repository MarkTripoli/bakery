import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  latestAgentReleases,
  npmLatestUrl,
  type ReleaseFetch,
} from "../../apps/server/src/modules/execution/agent-releases.ts";
import { AGENT_RELEASE_PACKAGES } from "../../packages/contracts/src/coding-agents.ts";

function registry(answers: Record<string, () => Response>): {
  fetcher: ReleaseFetch;
  asked: string[];
} {
  const asked: string[] = [];
  const fetcher: ReleaseFetch = (url) => {
    asked.push(url);
    const answer = answers[url];
    return answer
      ? Promise.resolve(answer())
      : Promise.resolve(new Response("not found", { status: 404 }));
  };
  return { fetcher, asked };
}

test("a scoped package keeps its scope and encodes the slash", () => {
  assertEquals(
    npmLatestUrl("@openai/codex"),
    "https://registry.npmjs.org/@openai%2Fcodex/latest",
  );
  assertEquals(
    npmLatestUrl("opencode-ai"),
    "https://registry.npmjs.org/opencode-ai/latest",
  );
});

test("each agent with a published package reads its latest version", async () => {
  const { fetcher, asked } = registry({
    [npmLatestUrl("@openai/codex")]: () => Response.json({ version: "0.64.0" }),
    [npmLatestUrl("@anthropic-ai/claude-code")]: () =>
      Response.json({ version: "2.1.7" }),
  });
  const releases = await latestAgentReleases(fetcher);
  assertEquals(
    asked.toSorted(),
    Object.values(AGENT_RELEASE_PACKAGES).map(npmLatestUrl).toSorted(),
  );
  assertEquals(
    releases.toSorted((a, b) => a.agentKey.localeCompare(b.agentKey)),
    [
      { agentKey: "claude_code", version: "2.1.7" },
      { agentKey: "codex", version: "0.64.0" },
    ],
  );
});

test("an unreadable version, a bad body or a failed request records nothing for that agent", async () => {
  const { fetcher } = registry({
    [npmLatestUrl("@openai/codex")]: () => Response.json({ version: "next" }),
    [npmLatestUrl("@anthropic-ai/claude-code")]: () =>
      new Response("not json", { status: 200 }),
    [npmLatestUrl("@mariozechner/pi-coding-agent")]: () => {
      throw new TypeError("network down");
    },
    [npmLatestUrl("opencode-ai")]: () => Response.json({ version: "0.15.2" }),
  });
  assertEquals(await latestAgentReleases(fetcher), [
    { agentKey: "acp:opencode", version: "0.15.2" },
  ]);
});
