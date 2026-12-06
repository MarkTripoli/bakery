import { withStoredOutlineSignOff } from "../../api/stored-outline-sign-off.ts";

type StepPage<Item> = {
  items: readonly Item[];
  nextCursor: string | null;
};

export async function stepsUntilWaiting<
  Item extends { stepKey: string; status: string },
  Page extends StepPage<Item>,
>(readPage: (cursor: string | undefined) => Promise<Page>): Promise<Page> {
  let page = await readPage(undefined);
  let items = page.items;
  while (
    !items.some((item) => item.status === "waiting") &&
    page.nextCursor !== null
  ) {
    page = await readPage(page.nextCursor);
    items = [...items, ...page.items];
  }
  return withStoredOutlineSignOff({ ...page, items });
}
