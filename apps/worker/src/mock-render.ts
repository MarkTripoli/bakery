import { realpath, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { z } from "zod";
import { DESIGN_OUTPUT_FOLDER } from "../../../packages/contracts/src/design-files.ts";
import type {
  BuiltinGatewayTool,
  GatewayCallResult,
} from "./files-gateway-tools.ts";
import { redactFreeformText } from "./freeform-files.ts";
import { harnessFault } from "./harness-common.ts";
import type { ExecutionOutcome } from "./executor.ts";
import {
  NotPlainFileError,
  PlainFileTooLargeError,
  readPlainFile,
  writePlainFile,
} from "./plain-file.ts";
import { startToolGateway, type ToolGatewaySession } from "./tool-gateway.ts";

export const BROWSER_CAPABILITY = "browser";
export const RENDER_TOOL_NAME = "render_html_to_png";
export const DESIGN_TOOL_SERVER_NAME = "bakery_design";
export const NO_BROWSER_DETAIL = "This machine has no browser to render mocks.";

export const MOCK_VIEWPORT_DEFAULTS = Object.freeze({
  width: 1440,
  height: 900,
  colorScheme: "light" as const,
});

const MIN_VIEWPORT = 240;
const MAX_VIEWPORT_WIDTH = 3840;
const MAX_VIEWPORT_HEIGHT = 4320;
const MAX_MOCK_BYTES = 10 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 30_000;

export type MockColorScheme = "light" | "dark";

export type MockRender = Readonly<{
  html: string;
  width: number;
  height: number;
  colorScheme: MockColorScheme;
}>;

export type BrowserRunner = Readonly<{
  available(): Promise<boolean>;
  render(request: MockRender): Promise<Uint8Array>;
}>;

export class BrowserUnavailableError extends Error {
  constructor() {
    super(NO_BROWSER_DETAIL);
    this.name = "BrowserUnavailableError";
  }
}

export const RenderArgumentsSchema = z.object({
  path: z.string().min(1).max(400).describe(
    "Path of the HTML mock inside out/, such as out/settings.html.",
  ),
  width: z.number().int().min(MIN_VIEWPORT).max(MAX_VIEWPORT_WIDTH).optional()
    .describe("Viewport width in CSS pixels; 1440 when left out."),
  height: z.number().int().min(MIN_VIEWPORT).max(MAX_VIEWPORT_HEIGHT)
    .optional().describe("Viewport height in CSS pixels; 900 when left out."),
  colorScheme: z.enum(["light", "dark"]).optional().describe(
    "The prefers-color-scheme the page sees; light when left out.",
  ),
}).strict().describe("Arguments of one render of an HTML mock to a PNG.");

export const RENDER_TOOL_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["path"],
  properties: {
    path: { type: "string", minLength: 1, maxLength: 400 },
    width: {
      type: "integer",
      minimum: MIN_VIEWPORT,
      maximum: MAX_VIEWPORT_WIDTH,
    },
    height: {
      type: "integer",
      minimum: MIN_VIEWPORT,
      maximum: MAX_VIEWPORT_HEIGHT,
    },
    colorScheme: { type: "string", enum: ["light", "dark"] },
  },
});

export const RENDER_TOOL_DESCRIPTION =
  "Render an HTML mock from out/ to a PNG at a viewport, with no network and no scripts. Give path, and optionally width and height (1440 by 900 when left out) and colorScheme light or dark. The tool names the PNG itself, <stem>-<width>x<height>-<scheme>.png beside the mock in out/, and publishes it with the run; the answer gives its path, so open the PNG at that path with Read and check it.";

const NOT_A_MOCK =
  `Give the path of an .html file inside ${DESIGN_OUTPUT_FOLDER}/.`;

function answer(text: string, isError = false): GatewayCallResult {
  return { content: [{ type: "text", text }], isError };
}

function isInside(root: string, target: string): boolean {
  const between = relative(root, target);
  return between !== "" && !between.startsWith("..") && !isAbsolute(between);
}

function mockTarget(outDir: string, path: string): string | undefined {
  const folder = `${DESIGN_OUTPUT_FOLDER}/`;
  const local = path.startsWith("./") ? path.slice(2) : path;
  const named = !isAbsolute(local) && local.startsWith(folder)
    ? local.slice(folder.length)
    : local;
  const target = resolve(outDir, named);
  return isInside(outDir, target) ? target : undefined;
}

function isAbsent(error: unknown): boolean {
  return error instanceof Error && "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR");
}

type FolderPlace = "inside" | "outside" | "absent";

async function folderPlace(
  outDir: string,
  target: string,
): Promise<FolderPlace> {
  const root = await realpath(outDir);
  let folder: string;
  try {
    folder = await realpath(dirname(target));
  } catch (error) {
    if (isAbsent(error)) return "absent";
    throw error;
  }
  return folder === root || isInside(root, folder) ? "inside" : "outside";
}

async function readMock(
  outDir: string,
  path: string,
): Promise<{ target: string; html: string } | string> {
  const target = mockTarget(outDir, path);
  const extension = extname(path).toLowerCase();
  if (target === undefined || (extension !== ".html" && extension !== ".htm")) {
    return NOT_A_MOCK;
  }
  const shown = `${DESIGN_OUTPUT_FOLDER}/${relative(outDir, target)}`;
  const missing = `${shown} does not exist yet; write it first.`;
  const place = await folderPlace(outDir, target);
  if (place === "outside") return NOT_A_MOCK;
  if (place === "absent") return missing;
  try {
    const bytes = await readPlainFile(target, { maxBytes: MAX_MOCK_BYTES });
    return { target, html: new TextDecoder().decode(bytes) };
  } catch (error) {
    if (error instanceof NotPlainFileError) {
      return `${shown} is not a plain file.`;
    }
    if (error instanceof PlainFileTooLargeError) {
      return "The mock is larger than 10 MiB; make it smaller first.";
    }
    if (isAbsent(error)) return missing;
    throw error;
  }
}

export function renderedImagePath(
  mockPath: string,
  request: Pick<MockRender, "width" | "height" | "colorScheme">,
): string {
  const stem = basename(mockPath, extname(mockPath));
  return join(
    dirname(mockPath),
    `${stem}-${request.width}x${request.height}-${request.colorScheme}.png`,
  );
}

async function renderedPng(
  runner: BrowserRunner,
  request: MockRender,
): Promise<Uint8Array | string> {
  try {
    if (!await runner.available()) throw new BrowserUnavailableError();
    return await runner.render(request);
  } catch (error) {
    return error instanceof BrowserUnavailableError
      ? NO_BROWSER_DETAIL
      : `The render failed: ${
        error instanceof Error ? error.message : String(error)
      }`;
  }
}

async function savedImage(
  image: string,
  png: Uint8Array,
  shown: string,
): Promise<string | undefined> {
  try {
    await writePlainFile(image, png);
    return undefined;
  } catch (error) {
    if (error instanceof NotPlainFileError) {
      return `${shown} already exists and is not a plain file (it may be a link or a folder), so the PNG was not written. Remove it and render again.`;
    }
    throw error;
  }
}

export function renderMockTool(
  outDir: string,
  runner: BrowserRunner,
  secrets: readonly string[] = [],
): BuiltinGatewayTool {
  return Object.freeze({
    name: RENDER_TOOL_NAME,
    description: RENDER_TOOL_DESCRIPTION,
    readOnly: false,
    inputSchema: RENDER_TOOL_SCHEMA,
    call: async (args: Record<string, unknown>) => {
      const parsed = RenderArgumentsSchema.safeParse(args);
      if (!parsed.success) {
        return answer(
          `Give path, and optionally width and height between ${MIN_VIEWPORT} and ${MAX_VIEWPORT_WIDTH} and colorScheme light or dark.`,
          true,
        );
      }
      const mock = await readMock(outDir, parsed.data.path);
      if (typeof mock === "string") return answer(mock, true);
      const request: MockRender = {
        html: redactFreeformText(mock.html, secrets),
        width: parsed.data.width ?? MOCK_VIEWPORT_DEFAULTS.width,
        height: parsed.data.height ?? MOCK_VIEWPORT_DEFAULTS.height,
        colorScheme: parsed.data.colorScheme ??
          MOCK_VIEWPORT_DEFAULTS.colorScheme,
      };
      const png = await renderedPng(runner, request);
      if (typeof png === "string") return answer(png, true);
      const image = renderedImagePath(mock.target, request);
      const shown = image;
      const refused = await savedImage(image, png, shown);
      if (refused !== undefined) return answer(refused, true);
      return answer(
        `Rendered ${shown} at ${request.width}x${request.height}, ${request.colorScheme}. Open it with Read and check it before you finish.`,
      );
    },
  });
}

export function startDesignToolGateway(
  outDir: string,
  runner: BrowserRunner,
  signal?: AbortSignal,
  secrets: readonly string[] = [],
): Promise<ToolGatewaySession> {
  return startToolGateway({
    listBuiltinTools: () =>
      Promise.resolve([renderMockTool(outDir, runner, secrets)]),
    listTools: () => Promise.resolve([]),
    invokeTool: () =>
      Promise.reject(new Error("DESIGN_TOOL_GATEWAY_HAS_NO_REMOTE_TOOLS")),
  }, signal);
}

export function designMcpServers(
  gateway: Pick<ToolGatewaySession, "url" | "token">,
): Record<string, unknown> {
  return {
    [DESIGN_TOOL_SERVER_NAME]: {
      type: "http",
      url: gateway.url,
      headers: { Authorization: `Bearer ${gateway.token}` },
    },
  };
}

export function browserUnavailableFault(
  naming: Readonly<{ prefix: string; title: string }>,
): ExecutionOutcome {
  return harnessFault(
    `${naming.prefix}_BROWSER_UNAVAILABLE`,
    `${NO_BROWSER_DETAIL} Run the step on a machine that reports the browser capability, or remove RenderMock from the step's tools.`,
    503,
    false,
    naming.title,
  );
}

export type MockPage = Readonly<{
  setContent(
    html: string,
    options: { waitUntil: "load"; timeout: number },
  ): Promise<unknown>;
  screenshot(options: { type: "png"; timeout: number }): Promise<Uint8Array>;
}>;

export type MockBrowserContext = Readonly<{
  newPage(): Promise<MockPage>;
}>;

export type MockBrowser = Readonly<{
  newContext(options: {
    viewport: { width: number; height: number };
    colorScheme: MockColorScheme;
    javaScriptEnabled: boolean;
    offline: boolean;
    serviceWorkers: "block";
  }): Promise<MockBrowserContext>;
  close(): Promise<void>;
}>;

export type ChromiumLauncher = Readonly<{
  executablePath(): string;
  launch(options: { headless: boolean; timeout: number }): Promise<MockBrowser>;
}>;

export type ChromiumLoader = () => Promise<ChromiumLauncher | undefined>;

const PLAYWRIGHT_MODULES = ["playwright", "@playwright/test"] as const;

async function importedChromium(
  name: string,
): Promise<ChromiumLauncher | undefined> {
  try {
    const loaded = await import(name) as { chromium?: ChromiumLauncher };
    return loaded.chromium;
  } catch {
    return undefined;
  }
}

export async function loadPlaywrightChromium(): Promise<
  ChromiumLauncher | undefined
> {
  for (const name of PLAYWRIGHT_MODULES) {
    const chromium = await importedChromium(name);
    if (chromium !== undefined) return chromium;
  }
  return undefined;
}

async function installedChromium(
  load: ChromiumLoader,
): Promise<ChromiumLauncher | undefined> {
  const chromium = await load().catch(() => undefined);
  if (chromium === undefined) return undefined;
  try {
    const info = await stat(chromium.executablePath());
    return info.isFile() ? chromium : undefined;
  } catch {
    return undefined;
  }
}

async function screenshotOf(
  browser: MockBrowser,
  request: MockRender,
): Promise<Uint8Array> {
  const context = await browser.newContext({
    viewport: { width: request.width, height: request.height },
    colorScheme: request.colorScheme,
    javaScriptEnabled: false,
    offline: true,
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  await page.setContent(request.html, {
    waitUntil: "load",
    timeout: RENDER_TIMEOUT_MS,
  });
  return new Uint8Array(
    await page.screenshot({ type: "png", timeout: RENDER_TIMEOUT_MS }),
  );
}

export function playwrightBrowserRunner(
  load: ChromiumLoader = loadPlaywrightChromium,
): BrowserRunner {
  return Object.freeze({
    available: async () => await installedChromium(load) !== undefined,
    render: async (request: MockRender) => {
      const chromium = await installedChromium(load);
      if (chromium === undefined) throw new BrowserUnavailableError();
      const browser = await chromium.launch({
        headless: true,
        timeout: RENDER_TIMEOUT_MS,
      });
      try {
        return await screenshotOf(browser, request);
      } finally {
        await browser.close();
      }
    },
  });
}
