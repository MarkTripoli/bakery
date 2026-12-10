import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runLink, parseLinkCommand } from "/home/marktripoli/Development/bakery-wt/rig-1425-machine-add/packages/worker-bootstrap/src/link.ts";

const [commandFile, workerOrigin, scratch] = process.argv.slice(2);
const pasted = readFileSync(commandFile, "utf8").trim();
const words = pasted.split(/\s+/);
const argv = words.slice(words.indexOf("link"));
const root = join(scratch, "root");
const command = parseLinkCommand([...argv, "--root", root], {}, { root });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const write = (text) => process.stdout.write(text);
write("$ " + pasted.replace(/--code \S+/, "--code ***") + "\n\n");
const code = await runLink(command, {
  isTerminal: true,
  ask: async (question) => {
    write(question);
    await sleep(3000);
    write("y\n");
    return "y";
  },
  waitForEnter: async () => {},
  write,
  fetch,
  now: () => new Date(),
  sleep,
  machine: { platform: "linux", arch: "x64", hostname: "build-box-01" },
  install: async (installRoot) => {
    mkdirSync(installRoot, { recursive: true, mode: 0o700 });
    return null;
  },
  registeredHost: async () => ({ kind: "none" }),
  startService: async (binding) => {
    const uid = process.getuid();
    const cgroup = "/sys/fs/cgroup/user.slice/user-" + uid + ".slice/user@" + uid + ".service/app.slice/bakery-rig1425-link";
    mkdirSync(cgroup);
    writeFileSync(cgroup + "/cgroup.subtree_control", "+cpu +memory +pids");
    const env = {
      PATH: scratch + "/bin:" + process.env.PATH,
      HOME: scratch + "/home",
      BAKERY_ENV: "test",
      BAKERY_SERVER_URL: workerOrigin,
      BAKERY_WORKER_ENROLLMENT_TOKEN_FILE: join(root, "enrollment-token"),
      BAKERY_WORKER_STATE_DIR: scratch + "/wstate",
      BAKERY_WORKER_NAME: binding.name,
      BAKERY_WORKER_CAPABILITIES: binding.capabilities.join(","),
      BAKERY_WORKER_SLOTS: String(binding.slots),
      BAKERY_WORKER_HEARTBEAT_MS: "2000",
      BAKERY_WORKER_CGROUP_ROOT: cgroup,
      BAKERY_WORKER_AGENT_WORKSPACE: scratch + "/repo",
    };
    const started = spawnSync("systemd-run", [
      "--user", "--unit=bakery-rig1425-link", "--collect", "--quiet",
      "--working-directory=/home/marktripoli/Development/bakery-wt/rig-1425-machine-add/apps/worker",
      "--property=StandardOutput=file:" + scratch + "/worker.log",
      "--property=StandardError=file:" + scratch + "/worker.err",
      ...Object.entries(env).map(([key, value]) => "--setenv=" + key + "=" + value),
      "bash", "scripts/run-worker.sh",
    ], { encoding: "utf8" });
    if (started.status !== 0) throw new Error(started.stderr);
  },
});
write("[exit " + code + "]\n");
process.exit(code);
