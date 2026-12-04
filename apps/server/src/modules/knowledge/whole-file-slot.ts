const MAX_WHOLE_FILES_IN_MEMORY = 1;

let inFlight = 0;
const waiting: Array<() => void> = [];

export async function withWholeFileSlot<T>(work: () => Promise<T>): Promise<T> {
  while (inFlight >= MAX_WHOLE_FILES_IN_MEMORY) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  inFlight += 1;
  try {
    return await work();
  } finally {
    inFlight -= 1;
    waiting.shift()?.();
  }
}
