type StepPage<Item> = {
  items: readonly Item[];
  nextCursor: string | null;
};

export async function everyStepPage<
  Item,
  Page extends StepPage<Item>,
>(readPage: (cursor: string | undefined) => Promise<Page>): Promise<Page> {
  let page = await readPage(undefined);
  let items = page.items;
  while (page.nextCursor !== null) {
    page = await readPage(page.nextCursor);
    items = [...items, ...page.items];
  }
  return { ...page, items };
}

export function latestFailedStep<Item extends { status: string }>(
  steps: readonly Item[],
): Item | undefined {
  return [...steps].reverse().find((step) => step.status === "failed");
}
