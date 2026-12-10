export const SIMULATOR_KEY_CODES = Object.freeze(
  {
    back: 4,
    home: 3,
    overview: 187,
    enter: 66,
    backspace: 67,
    delete: 112,
    tab: 61,
    escape: 111,
    up: 19,
    down: 20,
    left: 21,
    right: 22,
  } as const,
);

export type SimulatorKey = keyof typeof SIMULATOR_KEY_CODES;

export const SIMULATOR_TEXT_MAX_CHARACTERS = 500;

export type SimulatorInput =
  | Readonly<{ kind: "tap"; x: number; y: number }>
  | Readonly<{ kind: "key"; key: SimulatorKey }>
  | Readonly<{ kind: "text"; text: string }>;

export type FrameSize = Readonly<{ width: number; height: number }>;

const TYPABLE = /^[\u0020-\u007e]+$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_HEADER_BYTES = 24;

function isUnit(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

function isKey(value: unknown): value is SimulatorKey {
  return typeof value === "string" &&
    Object.hasOwn(SIMULATOR_KEY_CODES, value);
}

export function isTypable(text: string): boolean {
  return text.length > 0 && text.length <= SIMULATOR_TEXT_MAX_CHARACTERS &&
    TYPABLE.test(text) && !text.includes("%");
}

export function parseSimulatorInput(value: unknown): SimulatorInput | null {
  if (typeof value !== "object" || value === null) return null;
  const body = value as Record<string, unknown>;
  if (body.kind === "tap" && isUnit(body.x) && isUnit(body.y)) {
    return { kind: "tap", x: body.x, y: body.y };
  }
  if (body.kind === "key" && isKey(body.key)) {
    return { kind: "key", key: body.key };
  }
  if (
    body.kind === "text" && typeof body.text === "string" &&
    isTypable(body.text)
  ) return { kind: "text", text: body.text };
  return null;
}

export function pngSize(bytes: Uint8Array): FrameSize | null {
  if (bytes.byteLength < PNG_HEADER_BYTES) return null;
  if (PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function parseWindowSize(output: string): FrameSize | null {
  const found = [...output.matchAll(/(\d+)x(\d+)\s*$/gm)].at(-1);
  if (found === undefined) return null;
  const width = Number(found[1]);
  const height = Number(found[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

function pixel(unit: number, extent: number): number {
  return Math.min(extent - 1, Math.floor(unit * extent));
}

function quoted(text: string): string {
  return `'${text.replaceAll("'", "'\\''").replaceAll(" ", "%s")}'`;
}

export function adbInputArguments(
  input: SimulatorInput,
  size: FrameSize,
): readonly string[] {
  switch (input.kind) {
    case "tap":
      return [
        "shell",
        "input",
        "tap",
        String(pixel(input.x, size.width)),
        String(pixel(input.y, size.height)),
      ];
    case "key":
      return [
        "shell",
        "input",
        "keyevent",
        String(SIMULATOR_KEY_CODES[input.key]),
      ];
    case "text":
      return ["shell", "input", "text", quoted(input.text)];
  }
}
