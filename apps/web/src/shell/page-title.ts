import { useEffect } from "react";

export const PRODUCT_NAME = "Bakery";
const SEPARATOR = " · ";

function tidy(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

export function formatPageTitle(
  ...parts: readonly (string | null | undefined)[]
): string {
  const named: string[] = [];
  for (const part of parts.map(tidy)) {
    if (part !== "" && part !== PRODUCT_NAME && !named.includes(part)) {
      named.push(part);
    }
  }
  return [...named, PRODUCT_NAME].join(SEPARATOR);
}

export function readPageTitle(root: ParentNode): string {
  const heading = [...root.querySelectorAll("h1")].find((element) =>
    element.closest("[role='dialog'], [role='alertdialog']") === null
  );
  const crumbs = [
    ...root.querySelectorAll("nav[aria-label='breadcrumb' i] li"),
  ].map((crumb) =>
    tidy(
      crumb.querySelector(
        ":scope > a, :scope > span:not([role='presentation'])",
      )?.textContent,
    )
  ).filter((crumb) => crumb !== "");
  const current = crumbs.at(-1);
  const area = crumbs.length > 1 ? crumbs[0] : undefined;
  return formatPageTitle(tidy(heading?.textContent) || current, area);
}

export function useDocumentTitle(): void {
  useEffect(() => {
    let frame = 0;
    const apply = () => {
      frame = 0;
      const next = readPageTitle(document);
      if (document.title !== next) document.title = next;
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(apply);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    apply();
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, []);
}
