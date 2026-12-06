import type { Readable, Writable } from "node:stream";
import { AuthErrorCode } from "./modules/auth/domain/errors.ts";

export type TerminalInput = Readable & {
  setRawMode?(raw: boolean): unknown;
};

export type TerminalPrompts = Readonly<{
  prompt(label: string): Promise<string>;
  hidden(label: string): Promise<string>;
}>;

const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;
const END_OF_TEXT = 3;
const END_OF_TRANSMISSION = 4;
const BACKSPACE = 8;
const DELETE = 127;

function cancelled(): Error {
  return new Error(AuthErrorCode.BootstrapCancelled);
}

export function terminalPrompts(
  input: TerminalInput,
  output: Writable,
): TerminalPrompts {
  let pending: number[] = [];

  const write = (value: string) =>
    new Promise<void>((resolve) => {
      output.write(value, () => resolve());
    });

  const nextChunk = () =>
    new Promise<Uint8Array | null>((resolve) => {
      if (input.readableEnded || input.destroyed) {
        resolve(null);
        return;
      }
      const finish = (chunk: Uint8Array | null) => {
        input.off("data", onData);
        input.off("end", onEnd);
        input.off("close", onEnd);
        input.pause();
        resolve(chunk);
      };
      const onData = (chunk: Uint8Array) => finish(chunk);
      const onEnd = () => finish(null);
      input.on("data", onData);
      input.once("end", onEnd);
      input.once("close", onEnd);
      input.resume();
    });

  const nextByte = async (): Promise<number | null> => {
    while (pending.length === 0) {
      const chunk = await nextChunk();
      if (chunk === null) return null;
      pending = [...chunk];
    }
    return pending.shift() ?? null;
  };

  const decoded = (bytes: readonly number[]) =>
    new TextDecoder().decode(new Uint8Array(bytes));

  return {
    async prompt(label) {
      await write(`${label} `);
      const bytes: number[] = [];
      while (true) {
        const byte = await nextByte();
        if (byte === null) throw cancelled();
        if (byte === LINE_FEED) {
          return decoded(bytes).replace(/\r$/, "");
        }
        bytes.push(byte);
      }
    },
    async hidden(label) {
      await write(label);
      const bytes: number[] = [];
      let raw = false;
      try {
        input.setRawMode?.(true);
        raw = input.setRawMode !== undefined;
        while (true) {
          const byte = await nextByte();
          if (
            byte === null || byte === END_OF_TEXT ||
            byte === END_OF_TRANSMISSION
          ) {
            throw cancelled();
          }
          if (byte === LINE_FEED || byte === CARRIAGE_RETURN) {
            return decoded(bytes);
          }
          if (byte === BACKSPACE || byte === DELETE) {
            let start = bytes.length - 1;
            while (start > 0 && (bytes[start] & 0xc0) === 0x80) start--;
            if (start >= 0) bytes.splice(start);
          } else if (byte >= 32) {
            bytes.push(byte);
          }
        }
      } finally {
        if (raw) input.setRawMode?.(false);
        await write("\n");
      }
    },
  };
}
