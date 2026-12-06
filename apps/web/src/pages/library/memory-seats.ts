import { loopedStep } from "@bakery/i18n";
import { stepTitle } from "../task-timeline.ts";
import { withKind } from "./workflow-tree.ts";

export type MemorySeat = Readonly<{
  key: string;
  name: string;
  route: string;
}>;

type Node = Readonly<Record<string, unknown>>;

const record = (value: unknown): Node =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Node
    : {};
const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];
const text = (value: unknown): string => typeof value === "string" ? value : "";

function seatsOfRoute(route: Node, path: readonly string[]): MemorySeat[] {
  const seats = list(route.seats).flatMap((raw) => {
    const seat = record(raw);
    const step = seat.step === undefined ? seat : record(seat.step);
    const id = text(step.id);
    return id === "" ? [] : [{
      id,
      key: [...path, id].join("."),
      name: text(step.name) || id,
      route: text(route.name) || text(route.id),
    }];
  });
  const entry = text(route.entry);
  return [
    ...seats.filter((seat) => seat.id === entry),
    ...seats.filter((seat) => seat.id !== entry),
  ].map(({ id: _id, ...seat }) => seat);
}

function seatsOfNodes(
  nodes: unknown,
  prefix: readonly string[],
): MemorySeat[] {
  return list(nodes).flatMap((raw) => {
    const node = withKind(record(raw)) as Node;
    const path = [...prefix, text(node.id)];
    switch (node.kind) {
      case "route":
        return seatsOfRoute(node, path);
      case "repeat": {
        const seed = record(node.seed);
        return [
          ...(seed.form === "sequence" ? seatsOfNodes(seed.steps, path) : []),
          ...seatsOfNodes(node.steps, path),
        ];
      }
      case "sequence":
      case "forEach":
        return seatsOfNodes(node.steps, path);
      case "branch":
        return [
          ...seatsOfNodes(node.then, path),
          ...seatsOfNodes(node.else, path),
        ];
      case "parallel":
        return list(node.lanes).flatMap((lane) =>
          seatsOfNodes(record(lane).steps, [...path, text(record(lane).id)])
        );
      default:
        return [];
    }
  });
}

export function memorySeatsOf(definition: unknown): readonly MemorySeat[] {
  return seatsOfNodes(record(definition).steps, []);
}

export function seatStepName(
  t: Parameters<typeof stepTitle>[0],
  seats: readonly MemorySeat[],
  stepKey: string,
): string {
  const looped = loopedStep(stepKey);
  const placed = stepKey.replace(/@\d+/g, "");
  const seat = seats.find((candidate) => candidate.key === placed);
  return looped !== null && seat !== undefined
    ? t("tasks.run.step.turn", { seat: seat.name, turn: looped.pass })
    : stepTitle(t, { stepKey });
}
