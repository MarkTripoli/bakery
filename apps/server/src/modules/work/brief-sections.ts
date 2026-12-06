import { linesOutsideCode } from "@bakery/contracts/artifact-kinds";

type BriefListField = "acceptanceCriteria" | "uiSurfaces" | "outOfScope";

export type BriefLists = Partial<Record<BriefListField, string[]>>;

const SECTION_FIELDS = new Map<string, BriefListField>([
  ["acceptance criteria", "acceptanceCriteria"],
  ["ui surfaces", "uiSurfaces"],
  ["out of scope", "outOfScope"],
]);

const MAX_ITEMS = 32;
const MAX_ITEM_LENGTH = 1000;

const HEADING = /^[ \t]{0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const LIST_ITEM =
  /^([ \t]*)(?:[-*+]|\d{1,3}[.)])[ \t]+(?:\[[ xX]\](?:[ \t]+|$))?(.*)$/;

type Section = { field: BriefListField; level: number; indent?: number };

function listedUnderHeadings(
  description: string,
): ReadonlyMap<BriefListField, readonly string[]> {
  const listed = new Map<BriefListField, string[]>();
  let section: Section | undefined;
  let itemOpen = false;
  let afterBlank = false;
  for (const line of linesOutsideCode(description)) {
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const field = SECTION_FIELDS.get(
        heading[2]!.replace(/:$/, "").trim().toLowerCase(),
      );
      if (field !== undefined) section = { field, level };
      else if (section && level <= section.level) section = undefined;
      itemOpen = false;
      continue;
    }
    if (line.trim() === "") {
      afterBlank = true;
      continue;
    }
    const continues = itemOpen && (/^[ \t]/.test(line) || !afterBlank);
    afterBlank = false;
    if (section === undefined) continue;
    const items = listed.get(section.field) ?? [];
    const item = LIST_ITEM.exec(line);
    if (item && item[1]!.length <= (section.indent ?? 3)) {
      section.indent = item[1]!.length;
      items.push(item[2]!.trim());
      listed.set(section.field, items);
      itemOpen = true;
    } else if (continues) {
      items[items.length - 1] = `${items.at(-1)} ${line.trim()}`.trim();
    } else {
      itemOpen = false;
    }
  }
  return listed;
}

export function briefLists(description: string): BriefLists {
  const lists: BriefLists = {};
  for (const [field, found] of listedUnderHeadings(description)) {
    const items = found.filter((item) => item !== "");
    const carriedWhole = items.length <= MAX_ITEMS &&
      items.every((item) => item.length <= MAX_ITEM_LENGTH);
    if (items.length > 0 && carriedWhole) lists[field] = items;
  }
  return lists;
}
