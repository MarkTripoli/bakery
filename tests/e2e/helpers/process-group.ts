import { commandOutput } from "../../helpers/command-output.ts";
import { readdirSync, readFileSync } from "node:fs";

type ProcessGroup = {
  signal(name: "TERM" | "KILL"): Promise<void>;
  alive(): Promise<boolean>;
  members?(): Promise<string>;
  exited: Promise<unknown>;
};

export async function stopAfter<T>(
  failed: boolean,
  stop: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await stop();
  } catch (error) {
    if (!failed) throw error;
    console.error(String(error));
  }
}

/** Wait for every owned group member, not just the launcher, before cleanup. */
export async function terminateProcessGroup(
  group: ProcessGroup,
  pause: () => Promise<void> = () =>
    new Promise((resolve) => setTimeout(resolve, 50)),
): Promise<void> {
  const drained = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (!await group.alive()) return true;
      await pause();
    }
    return !await group.alive();
  };
  await group.signal("TERM");
  if (!await drained()) {
    // The launcher can exit before a child. Escalate even in that case.
    await group.signal("KILL");
    if (!await drained()) {
      throw new Error(
        `OWNED_PROCESS_GROUP_NOT_CLEANED\n${await group.members?.() ?? ""}`,
      );
    }
  }
  await group.exited;
}

export function ownedProcessGroup(
  command: Readonly<{ pid: number; status: Promise<unknown> }>,
): ProcessGroup {
  const send = (name: "TERM" | "KILL" | "0") =>
    commandOutput("kill", {
      args: [`-${name}`, `-${command.pid}`],
    });
  return {
    signal: async (name) => {
      await send(name);
    },
    alive: async () => {
      const members = runningGroupMembers(command.pid);
      return members === undefined ? (await send("0")).success : members > 0;
    },
    members: async () => {
      const listed = await commandOutput("ps", {
        args: ["-eo", "pid,ppid,pgid,stat,comm"],
      });
      return new TextDecoder().decode(listed.stdout).split("\n")
        .filter((line) => line.trim().split(/\s+/)[2] === String(command.pid))
        .join("\n");
    },
    exited: command.status,
  };
}
export function runningGroupMembers(
  groupId: number,
  procRoot = "/proc",
): number | undefined {
  let entries: string[];
  try {
    entries = readdirSync(procRoot);
  } catch {
    return undefined;
  }
  let running = 0;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let stat: string;
    try {
      stat = readFileSync(`${procRoot}/${entry}/stat`, "utf8");
    } catch {
      continue;
    }
    const [state, , group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (Number(group) === groupId && state !== "Z" && state !== "X") running++;
  }
  return running;
}
