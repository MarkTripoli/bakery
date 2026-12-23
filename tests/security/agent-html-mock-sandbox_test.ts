import { test } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";

const WEB_SOURCE = new URL("../../apps/web/src/", import.meta.url);
const VIEWER = new URL("components/artifact-viewer.tsx", WEB_SOURCE);

function tagEnd(source: string, from: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let at = from; at < source.length; at += 1) {
    const character = source.charAt(at);
    if (quote !== null) {
      if (character === quote) quote = null;
    } else if (character === '"' || character === "'" || character === "`") {
      quote = character;
    } else if (character === "{") depth += 1;
    else if (character === "}") depth -= 1;
    else if (character === ">" && depth === 0) return at;
  }
  return source.length - 1;
}

function openingTags(source: string, name: string): string[] {
  const tags: string[] = [];
  const start = new RegExp(`<${name}(?=[\\s/>])`, "g");
  for (
    let found = start.exec(source);
    found !== null;
    found = start.exec(source)
  ) {
    tags.push(source.slice(found.index, tagEnd(source, found.index) + 1));
  }
  return tags;
}

const framesAgentHtml = (tag: string): boolean => /\ssrcDoc\s*=/.test(tag);

function sandboxProblems(tag: string): string[] {
  const problems: string[] = [];
  const sandboxes = [...tag.matchAll(/\ssandbox(?=[\s=/>])/g)].length;
  if (sandboxes !== 1) problems.push(`names sandbox ${sandboxes} times`);
  if (!/\ssandbox=""(?=[\s/>])/.test(tag)) {
    problems.push('sandbox is not the empty string literal sandbox=""');
  }
  if (/allow-/.test(tag)) problems.push("grants an allow- token");
  if (/\sallow\s*=/.test(tag)) problems.push("sets a permissions allow list");
  if (/\{\s*\.\.\./.test(tag)) {
    problems.push("spreads props it cannot vouch for");
  }
  if (/\ssrc\s*=/.test(tag)) problems.push("also loads a src");
  return problems;
}

async function webSources(): Promise<readonly [string, string][]> {
  const names = await readdir(WEB_SOURCE, { recursive: true });
  const sources: [string, string][] = [];
  for (const name of names.filter((one) => one.endsWith(".tsx")).sort()) {
    sources.push([name, await readFile(new URL(name, WEB_SOURCE), "utf8")]);
  }
  return sources;
}

test("the artifact viewer frames agent HTML in a fully closed sandbox", async () => {
  const source = await readFile(VIEWER, "utf8");
  const frames = openingTags(source, "iframe").filter(framesAgentHtml);
  assertEquals(frames.length, 1, "one frame shows a mock written by an agent");
  const [mock] = frames;
  assert(mock !== undefined);
  assert(mock.includes('data-slot="artifact-mock"'), mock);
  assertEquals(sandboxProblems(mock), [], mock);
  assert(mock.includes('referrerPolicy="no-referrer"'), mock);
});

test("the mock frame is given a policy that loads nothing from the network", async () => {
  const source = await readFile(VIEWER, "utf8");
  const [mock] = openingTags(source, "iframe").filter(framesAgentHtml);
  assert(mock !== undefined);
  assert(/\ssrcDoc=\{withoutNetwork\(content\.html\)\}/.test(mock), mock);
  assert(
    source.includes(
      "content=\\\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:\\\"",
    ),
    "the policy refuses every source but inline styles and data images",
  );
});

test("no page in the web app frames inline HTML with a looser sandbox", async () => {
  const framing: string[] = [];
  for (const [name, source] of await webSources()) {
    for (const tag of openingTags(source, "iframe").filter(framesAgentHtml)) {
      framing.push(name);
      assertEquals(sandboxProblems(tag), [], `${name}: ${tag}`);
    }
  }
  assert(framing.includes("components/artifact-viewer.tsx"), framing.join());
});

test("the sandbox check refuses every way of loosening the frame", () => {
  const closed =
    '<iframe data-slot="artifact-mock" sandbox="" srcDoc={html} title={label} />';
  assertEquals(sandboxProblems(closed), []);
  for (
    const loosened of [
      '<iframe sandbox="allow-scripts" srcDoc={html} />',
      '<iframe sandbox="allow-same-origin" srcDoc={html} />',
      "<iframe sandbox={sandbox} srcDoc={html} />",
      "<iframe srcDoc={html} />",
      '<iframe sandbox="" sandbox="allow-scripts" srcDoc={html} />',
      '<iframe sandbox="" allow="camera" srcDoc={html} />',
      '<iframe sandbox="" {...rest} srcDoc={html} />',
      '<iframe sandbox="" src="https://example.test" srcDoc={html} />',
    ]
  ) {
    assert(sandboxProblems(loosened).length > 0, loosened);
  }
});

test("the tag reader keeps arrows and nested braces inside one tag", () => {
  const source =
    '<div><iframe sandbox="" srcDoc={pick(() => a > b ? "x" : `y>`)} title="t" /><p>after</p></div>';
  assertEquals(openingTags(source, "iframe"), [
    '<iframe sandbox="" srcDoc={pick(() => a > b ? "x" : `y>`)} title="t" />',
  ]);
});
