import { chromium } from "/home/marktripoli/Development/bakery-wt/rig-1425-machine-add/apps/web/node_modules/@playwright/test/index.mjs";
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";

const [web, workerOrigin, scratch, email, password] = process.argv.slice(2);
const out = scratch + "/out";
mkdirSync(out, { recursive: true });
const started = Date.now();
const mark = (text) => console.log(((Date.now() - started) / 1000).toFixed(1) + "s " + text);
const browser = await chromium.launch();
const signIn = await browser.newContext({ baseURL: web });
const signInPage = await signIn.newPage();
await signInPage.goto("/sign-in");
await signInPage.getByLabel("Email").fill(email);
await signInPage.getByLabel("Password", { exact: true }).fill(password);
await signInPage.getByRole("button", { name: "Sign in", exact: true }).click();
await signInPage.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
const session = await signIn.storageState();
await signIn.close();
mark("signed in");
const context = await browser.newContext({
  baseURL: web,
  storageState: session,
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: out, size: { width: 1280, height: 800 } },
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
await page.goto("/machines/new");
await page.getByLabel("Name").waitFor();
await page.waitForTimeout(1200);
await page.getByLabel("Name").pressSequentially("build-box-01", { delay: 40 });
await page.waitForTimeout(800);
await page.getByRole("button", { name: "Show the command" }).click();
await page.locator("[data-ui-component=codeBlock]").first().waitFor();
mark("command shown");
await page.waitForTimeout(1500);
await page.screenshot({ path: out + "/01-command.png" });
await page.getByRole("button", { name: /^Copy/ }).first().click();
await page.getByRole("button", { name: "Copied", exact: true }).waitFor();
const pasted = await page.evaluate(() => navigator.clipboard.readText());
if (!/ link .*--code /.test(pasted)) throw new Error("the copied text is not the link command");
writeFileSync(scratch + "/command.txt", pasted + "\n", { mode: 0o600 });
mark("command copied");
await page.waitForTimeout(1500);
const terminal = spawn("script", [
  "-q", "-T", out + "/terminal.timing", "-c",
  "node --experimental-transform-types --no-warnings " + scratch + "/driver.mjs " + scratch + "/command.txt " + workerOrigin + " " + scratch,
  out + "/terminal.txt",
], { stdio: "ignore" });
const exited = new Promise((resolve) => terminal.on("exit", resolve));
mark("terminal started");
const status = page.getByTestId("machine-add-status");
let last = "";
const deadline = Date.now() + 180000;
let ready = false;
while (Date.now() < deadline) {
  const text = (await status.textContent().catch(() => "")) ?? "";
  if (text !== last) { mark("status: " + text); last = text; }
  if (text === "build-box-01 is ready.") { ready = true; break; }
  await page.waitForTimeout(500);
}
if (!ready) throw new Error("the machine did not read Ready: " + last);
await page.waitForTimeout(2500);
await page.screenshot({ path: out + "/02-ready.png", fullPage: true });
await page.waitForTimeout(2000);
const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r("terminal still running"), 5000))]);
mark("terminal exit: " + code);
const video = page.video();
await context.close();
await browser.close();
console.log("VIDEO " + (await video.path()));
