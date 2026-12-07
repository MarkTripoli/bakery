import {
  REPOSITORY_INSPECTION_EXECUTABLES,
  REPOSITORY_INSPECTION_LIMITS,
} from "../../../packages/config/src/env.ts";

export const repositoryInspectionChild = (
  tools: Readonly<Record<string, string>> = REPOSITORY_INSPECTION_EXECUTABLES,
): string => `
const limits = ${JSON.stringify(REPOSITORY_INSPECTION_LIMITS)};
const executables = { ...${JSON.stringify(tools)}, node: process.execPath };
const { spawn } = require('node:child_process');
const ownerPid = process.ppid;
const ownerWatch = setInterval(() => { if (process.ppid !== ownerPid) process.exit(125); }, 25);
const stdin = [];
let inputBytes = 0;
for await (const bytes of process.stdin) { inputBytes += bytes.length; if (inputBytes > 100000) process.exit(126); stdin.push(bytes); }
const merged = new Uint8Array(inputBytes);
let position = 0;
for (const bytes of stdin) { merged.set(bytes, position); position += bytes.length; }
const { input, receipt, sourceDirectory, startedAt } = JSON.parse(new TextDecoder().decode(merged));
if (Date.parse(receipt.expiresAt) <= Date.now()) process.exit(126);
const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
async function command(tool, args) {
  const started = performance.now();
  const missing = () => ({ status: 'missing', reason: 'tool_missing', exitCode: null, outputDigest: null, durationMs: Math.min(limits.commandMs, Math.floor(performance.now()-started)), text: '' });
  if (!executables[tool]) return missing();
  const env = tool === 'deno' ? { DENO_DIR: require('node:path').join(require('node:os').tmpdir(), 'deno-cache') } : {};
  const child = spawn(executables[tool], args, { cwd: sourceDirectory, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => { child.once('error', () => resolve({ failedToStart: true })); child.once('close', (code, signal) => resolve({ code, signal })); });
  let breach = null;
  let total = 0;
  const kill = () => { try { child.kill('SIGKILL'); } catch {} };
  const timer = setTimeout(() => { breach = 'deadline'; kill(); }, limits.commandMs);
  const consume = async stream => {
    const chunks = [];
    let length = 0;
    for await (const bytes of stream) {
      total += bytes.length;
      if (total > limits.outputBytes) { breach = 'output_limit'; kill(); continue; }
      chunks.push(bytes); length += bytes.length;
    }
    const result = new Uint8Array(length);
    let offset = 0;
    for (const bytes of chunks) { result.set(bytes, offset); offset += bytes.length; }
    return result;
  };
  try {
    const [stdout, stderr, status] = await Promise.all([consume(child.stdout), consume(child.stderr), exited]);
    if (status.failedToStart) return missing();
    const success = status.code === 0;
    const combined = new Uint8Array(stdout.length+stderr.length);
    combined.set(stdout); combined.set(stderr, stdout.length);
    return { status: !breach && success ? 'passed' : 'failed', reason: breach ?? (success ? 'verified' : 'exit_nonzero'), exitCode: breach ? null : typeof status.code === 'number' && status.code >= 0 && status.code <= 255 ? status.code : null, outputDigest: await digest(combined), durationMs: Math.min(limits.commandMs, Math.floor(performance.now()-started)), text: new TextDecoder().decode(stdout) };
  } finally { clearTimeout(timer); }
}
const tools = [];
const evidence = {};
for (const definition of input.profile.config.checkPolicy.tools) {
  const result = await command(definition.tool, ['--version']);
  const line = result.text.split('\\n')[0].trim();
  const available = result.status === 'passed' && line.length > 0 && line.length <= 256 && [...line].every(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127);
  const tool = { tool: definition.tool, status: available ? 'available' : 'missing', version: available ? line : null, outputDigest: available ? result.outputDigest : null };
  tools.push(tool); evidence[definition.tool] = { ...result, available };
}
const checks = [];
for (const check of input.profile.config.checkPolicy.checks) {
  let result;
  if (check.template === 'source.integrity.v1') result = { status: 'passed', reason: 'verified', exitCode: null, outputDigest: input.source.manifestDigest, durationMs: 0 };
  else if (process.platform !== 'linux') result = { status: 'unsupported', reason: 'platform_mismatch', exitCode: null, outputDigest: null, durationMs: 0 };
  else if (check.template === 'unsupported.v1') result = { status: 'unsupported', reason: 'unsupported_command', exitCode: null, outputDigest: null, durationMs: 0 };
  else if (!check.tool || !evidence[check.tool]?.available) result = { status: 'missing', reason: 'tool_missing', exitCode: null, outputDigest: null, durationMs: evidence[check.tool]?.durationMs ?? 0 };
  else if (check.template === 'tool.version.v1') result = evidence[check.tool];
  else if (check.template === 'node.syntax.v1' && check.tool === 'node' && check.paths.length === 1) result = await command('node', ['--check', check.paths[0]]);
  else if (check.template === 'deno.check.v1' && check.tool === 'deno' && check.paths.length > 0) result = await command('deno', ['check', '--no-remote', '--no-npm', '--no-config', '--no-lock', ...check.paths]);
  else result = { status: 'unsupported', reason: 'unsupported_command', exitCode: null, outputDigest: null, durationMs: 0 };
  checks.push({ id: check.id, template: check.template, required: check.required, status: result.status, reason: result.reason, exitCode: result.exitCode, outputDigest: result.outputDigest, durationMs: Math.min(60000, result.durationMs) });
}
const report = { input, receipt, host: { workerHostId: receipt.workerHostId, os: process.platform === 'darwin' ? 'macos' : process.platform, architecture: process.arch, tools }, checks, startedAt, completedAt: new Date().toISOString() };
const bytes = new TextEncoder().encode(JSON.stringify(report));
if (bytes.length > limits.reportBytes || Date.parse(receipt.expiresAt) <= Date.now()) process.exit(126);
await new Promise((resolve, reject) => process.stdout.write(bytes, error => error ? reject(error) : resolve()));
clearInterval(ownerWatch);
`;

export const REPOSITORY_INSPECTION_CHILD = repositoryInspectionChild();
