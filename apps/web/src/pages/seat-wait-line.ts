import {
  formatList,
  type SupportedLocale,
  type Translator,
} from "@bakery/i18n";
import { unplacedStepTitle } from "./task-timeline.ts";

type SeatWaitFacts = Readonly<{
  limit: "seat" | "runs" | "sessions" | "counter";
  team: string;
  seat: string;
  counter?: "open_pull_requests" | "items_held" | "items_waiting_people";
  counterSeats?: readonly string[];
  inUse: number;
  capacity: number;
}>;

const COUNTER_LINES = {
  open_pull_requests: "tasks.run.line.counterWait.openPullRequests",
  items_held: "tasks.run.line.counterWait.itemsHeld",
  items_waiting_people: "tasks.run.line.counterWait.itemsWaitingPeople",
} as const;

function lineKey(wait: SeatWaitFacts) {
  if (wait.limit === "runs") return "tasks.run.line.runsWait";
  if (wait.limit === "sessions") return "tasks.run.line.sessionsWait";
  return wait.counter === undefined
    ? "tasks.run.line.seatWait"
    : COUNTER_LINES[wait.counter];
}

export function seatWaitLine(
  t: Translator,
  wait: SeatWaitFacts,
  locale: SupportedLocale,
): string {
  return t(lineKey(wait), {
    team: unplacedStepTitle(t, wait.team),
    seat: unplacedStepTitle(t, wait.seat),
    places: formatList(
      (wait.counterSeats ?? [wait.seat]).map((seat) =>
        unplacedStepTitle(t, seat)
      ),
      locale,
      { type: "disjunction" },
    ),
    inUse: wait.inUse,
    capacity: wait.capacity,
  });
}
