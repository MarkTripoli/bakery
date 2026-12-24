import { test } from "node:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  type BrowserRunner,
  BrowserUnavailableError,
  browserUnavailableFault,
  type ChromiumLauncher,
  MOCK_VIEWPORT_DEFAULTS,
  type MockRender,
  NO_BROWSER_DETAIL,
  playwrightBrowserRunner,
  RENDER_TOOL_DESCRIPTION,
  RENDER_TOOL_NAME,
  renderMockTool,
} from "../../apps/worker/src/mock-render.ts";

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const MOCK =
  "<!doctype html><style>@media (prefers-color-scheme: dark){body{background:#000}}</style><h1>Settings</h1>";
const OUTSIDE = "kept outside out/";

function fakeRunner(available = true) {
  const renders: MockRender[] = [];
  const runner: BrowserRunner = {
    available: () => Promise.resolve(available),
    render: (request) => {
      renders.push(request);
      return Promise.resolve(PNG);
    },
  };
  return { runner, renders };
}

async function outFolder() {
  const root = await mkdtemp(join(tmpdir(), "bakery-mock-render-"));
  const outDir = join(root, "out");
  await mkdir(join(outDir, "screens"), { recursive: true });
  await writeFile(join(outDir, "settings.html"), MOCK);
  await writeFile(join(outDir, "screens", "home.html"), MOCK);
  return { root, outDir, done: () => rm(root, { recursive: true }) };
}

type Answer = { content: { type: string; text: string }[]; isError: boolean };

async function call(
  outDir: string,
  runner: BrowserRunner,
  args: Record<string, unknown>,
): Promise<Answer> {
  return await renderMockTool(outDir, runner).call(args) as Answer;
}

test("the render tool is offered as render_html_to_png with a path and a viewport", () => {
  const tool = renderMockTool("/tmp/out", fakeRunner().runner);
  assertEquals(tool.name, RENDER_TOOL_NAME);
  assertEquals(tool.readOnly, false);
  const schema = tool.inputSchema as {
    required: string[];
    properties: Record<string, unknown>;
  };
  assertEquals(schema.required, ["path"]);
  assertEquals(Object.keys(schema.properties).sort(), [
    "colorScheme",
    "height",
    "path",
    "width",
  ]);
});

test("the render tool says it names the PNG itself and answers with its path", () => {
  assert(
    RENDER_TOOL_DESCRIPTION.includes(
      "names the PNG itself, <stem>-<width>x<height>-<scheme>.png",
    ),
    RENDER_TOOL_DESCRIPTION,
  );
  assert(RENDER_TOOL_DESCRIPTION.includes("the answer gives its path"));
});

test("a mock renders at 1440x900 light by default and the PNG lands beside it in out/", async () => {
  const folder = await outFolder();
  try {
    const { runner, renders } = fakeRunner();
    const answer = await call(folder.outDir, runner, {
      path: "out/settings.html",
    });
    assertEquals(answer.isError, false);
    assertEquals(MOCK_VIEWPORT_DEFAULTS, {
      width: 1440,
      height: 900,
      colorScheme: "light",
    });
    assertEquals(renders, [{
      html: MOCK,
      width: 1440,
      height: 900,
      colorScheme: "light",
    }]);
    const image = join(folder.outDir, "settings-1440x900-light.png");
    assertEquals([...await readFile(image)], [...PNG]);
    assertEquals((await stat(image)).mode & 0o777, 0o600);
    assert(
      answer.content[0]!.text.includes(`Rendered ${image} at`),
      answer.content[0]!.text,
    );
  } finally {
    await folder.done();
  }
});

test("a render over an earlier PNG replaces it whole", async () => {
  const folder = await outFolder();
  try {
    const image = join(folder.outDir, "settings-1440x900-light.png");
    await writeFile(image, new Uint8Array(64).fill(7));
    const answer = await call(folder.outDir, fakeRunner().runner, {
      path: "settings.html",
    });
    assertEquals(answer.isError, false);
    assertEquals([...await readFile(image)], [...PNG]);
  } finally {
    await folder.done();
  }
});

test("a mock renders dark with prefers-color-scheme dark", async () => {
  const folder = await outFolder();
  try {
    const { runner, renders } = fakeRunner();
    const answer = await call(folder.outDir, runner, {
      path: "settings.html",
      colorScheme: "dark",
    });
    assertEquals(answer.isError, false);
    assertEquals(renders[0]!.colorScheme, "dark");
    assertEquals(renders[0]!.width, 1440);
    await stat(join(folder.outDir, "settings-1440x900-dark.png"));
  } finally {
    await folder.done();
  }
});

test("a mock renders at a 390x844 phone viewport, in a subfolder of out/", async () => {
  const folder = await outFolder();
  try {
    const { runner, renders } = fakeRunner();
    const answer = await call(folder.outDir, runner, {
      path: "out/screens/home.html",
      width: 390,
      height: 844,
    });
    assertEquals(answer.isError, false);
    assertEquals([renders[0]!.width, renders[0]!.height], [390, 844]);
    await stat(join(folder.outDir, "screens", "home-390x844-light.png"));
  } finally {
    await folder.done();
  }
});

test("a link where the PNG would go is refused and its target is left untouched", async () => {
  const folder = await outFolder();
  try {
    const outside = join(folder.root, "outside.png");
    await writeFile(outside, OUTSIDE);
    const image = join(folder.outDir, "settings-1440x900-light.png");
    await symlink(outside, image);
    const answer = await call(folder.outDir, fakeRunner().runner, {
      path: "settings.html",
    });
    assertEquals(answer.isError, true);
    assert(
      answer.content[0]!.text.includes("is not a plain file"),
      answer.content[0]!.text,
    );
    assertEquals(await readFile(outside, "utf8"), OUTSIDE);
    assert((await lstat(image)).isSymbolicLink());
  } finally {
    await folder.done();
  }
});

test("a dangling link where the PNG would go is refused and creates nothing", async () => {
  const folder = await outFolder();
  try {
    const outside = join(folder.root, "never-written.png");
    await symlink(outside, join(folder.outDir, "settings-1440x900-dark.png"));
    const answer = await call(folder.outDir, fakeRunner().runner, {
      path: "settings.html",
      colorScheme: "dark",
    });
    assertEquals(answer.isError, true);
    assertEquals(await stat(outside).then(() => true, () => false), false);
  } finally {
    await folder.done();
  }
});

test("a folder where the PNG would go is refused", async () => {
  const folder = await outFolder();
  try {
    await mkdir(join(folder.outDir, "settings-1440x900-light.png"));
    const answer = await call(folder.outDir, fakeRunner().runner, {
      path: "settings.html",
    });
    assertEquals(answer.isError, true);
    assert(
      answer.content[0]!.text.includes(
        "out/settings-1440x900-light.png already exists and is not a plain file",
      ),
      answer.content[0]!.text,
    );
  } finally {
    await folder.done();
  }
});

test("a machine with no browser answers in plain words and renders nothing", async () => {
  const folder = await outFolder();
  try {
    const { runner, renders } = fakeRunner(false);
    const answer = await call(folder.outDir, runner, {
      path: "settings.html",
    });
    assertEquals(answer.isError, true);
    assertEquals(answer.content[0]!.text, NO_BROWSER_DETAIL);
    assertEquals(renders, []);
  } finally {
    await folder.done();
  }
});

test("a browser that disappears mid-render is reported the same way", async () => {
  const folder = await outFolder();
  try {
    const runner: BrowserRunner = {
      available: () => Promise.resolve(true),
      render: () => Promise.reject(new BrowserUnavailableError()),
    };
    const answer = await call(folder.outDir, runner, {
      path: "settings.html",
    });
    assertEquals(answer.content[0]!.text, NO_BROWSER_DETAIL);
  } finally {
    await folder.done();
  }
});

test("the no-browser fault is typed and says so plainly", () => {
  const outcome = browserUnavailableFault({
    prefix: "CLAUDE_HARNESS",
    title: "The Claude Code harness could not complete the bounded task",
  });
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  const fault = outcome.fault as {
    code: string;
    detail: string;
    retryable: boolean;
  };
  assertEquals(fault.code, "CLAUDE_HARNESS_BROWSER_UNAVAILABLE");
  assert(
    fault.detail.startsWith("This machine has no browser to render mocks"),
    fault.detail,
  );
  assertEquals(fault.retryable, false);
});

test("only an .html file inside out/ is rendered", async () => {
  const folder = await outFolder();
  try {
    await writeFile(join(folder.root, "outside.html"), MOCK);
    await symlink(
      join(folder.root, "outside.html"),
      join(folder.outDir, "linked.html"),
    );
    const { runner, renders } = fakeRunner();
    for (
      const path of [
        "../outside.html",
        join(folder.root, "outside.html"),
        "linked.html",
        "missing.html",
        "settings.txt",
      ]
    ) {
      const answer = await call(folder.outDir, runner, { path });
      assertEquals(answer.isError, true, path);
    }
    const tooSmall = await call(folder.outDir, runner, {
      path: "settings.html",
      width: 10,
    });
    assertEquals(tooSmall.isError, true);
    assertEquals(renders, []);
  } finally {
    await folder.done();
  }
});

test("a link in place of a mock is refused even when it points at a mock inside out/", async () => {
  const folder = await outFolder();
  try {
    await symlink(
      join(folder.outDir, "settings.html"),
      join(folder.outDir, "alias.html"),
    );
    const { runner, renders } = fakeRunner();
    const answer = await call(folder.outDir, runner, { path: "alias.html" });
    assertEquals(answer.isError, true);
    assertEquals(
      answer.content[0]!.text,
      "out/alias.html is not a plain file.",
    );
    assertEquals(renders, []);
  } finally {
    await folder.done();
  }
});

test("a mock reached through a folder that links outside out/ is refused", async () => {
  const folder = await outFolder();
  try {
    await mkdir(join(folder.root, "elsewhere"));
    await writeFile(join(folder.root, "elsewhere", "page.html"), OUTSIDE);
    await symlink(
      join(folder.root, "elsewhere"),
      join(folder.outDir, "linked"),
    );
    const { runner, renders } = fakeRunner();
    const answer = await call(folder.outDir, runner, {
      path: "linked/page.html",
    });
    assertEquals(answer.isError, true);
    assertEquals(renders, []);
  } finally {
    await folder.done();
  }
});

test("a mock swapped for a link while renders run is never read through the link", async () => {
  const folder = await outFolder();
  try {
    const outside = join(folder.root, "outside.html");
    await writeFile(outside, OUTSIDE);
    const target = join(folder.outDir, "settings.html");
    const { runner, renders } = fakeRunner();
    let swapping = true;
    const swaps = (async () => {
      for (let round = 0; swapping; round += 1) {
        const link = join(folder.outDir, `swap-${round}.link`);
        const file = join(folder.outDir, `swap-${round}.file`);
        await symlink(outside, link);
        await rename(link, target);
        await writeFile(file, MOCK);
        await rename(file, target);
      }
    })();
    const answers: Answer[] = [];
    try {
      for (let round = 0; round < 200; round += 1) {
        answers.push(
          await call(folder.outDir, runner, { path: "settings.html" }),
        );
      }
    } finally {
      swapping = false;
      await swaps;
    }
    for (const render of renders) assertEquals(render.html, MOCK);
    for (const answer of answers) {
      const text = answer.content[0]!.text;
      assert(
        !answer.isError || text === "out/settings.html is not a plain file.",
        text,
      );
    }
  } finally {
    await folder.done();
  }
});

test("the Playwright runner reports no browser when Chromium cannot be loaded or found", async () => {
  assertEquals(
    await playwrightBrowserRunner(() => Promise.resolve(undefined)).available(),
    false,
  );
  const missing: ChromiumLauncher = {
    executablePath: () => "/nonexistent/chromium",
    launch: () => Promise.reject(new Error("never launched")),
  };
  const runner = playwrightBrowserRunner(() => Promise.resolve(missing));
  assertEquals(await runner.available(), false);
  let thrown: unknown;
  try {
    await runner.render({
      html: MOCK,
      width: 1440,
      height: 900,
      colorScheme: "light",
    });
  } catch (error) {
    thrown = error;
  }
  assert(thrown instanceof BrowserUnavailableError);
});
