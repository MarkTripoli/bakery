const STORED_SIGN_OFF = "plan_signoff.approve";
const OUTLINE_SIGN_OFF = "outline_signoff.approve";
const LOOP_PREFIX = /^.*@\d+\./;

function stepIdOf(stepKey: string): string {
  return stepKey.replace(LOOP_PREFIX, "").split(".")[0] ?? "";
}

export function withStoredOutlineSignOff<
  Page extends { items: readonly { stepKey: string }[] },
>(page: Page): Page {
  const ids = new Set(page.items.map((item) => stepIdOf(item.stepKey)));
  if (!ids.has("outline") || ids.has("plan")) return page;
  return {
    ...page,
    items: page.items.map((item) =>
      item.stepKey === STORED_SIGN_OFF
        ? { ...item, stepKey: OUTLINE_SIGN_OFF }
        : item
    ),
  };
}
