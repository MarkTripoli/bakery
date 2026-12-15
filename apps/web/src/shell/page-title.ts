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

export type PageHeading = Readonly<{ text: string; inDialog: boolean }>;

export type PageOutline = Readonly<{
  headings: readonly PageHeading[];
  crumbs: readonly string[];
  loading: boolean;
}>;

export type PageTitle = Readonly<{ title: string; settled: boolean }>;

export function titleFromOutline(outline: PageOutline): PageTitle {
  const crumbs = outline.crumbs.map(tidy).filter((crumb) => crumb !== "");
  const area = crumbs.length > 1 ? crumbs[0] : undefined;
  if (outline.loading) {
    return { title: formatPageTitle(area), settled: false };
  }
  const heading = outline.headings.find((candidate) =>
    !candidate.inDialog && tidy(candidate.text) !== ""
  );
  return {
    title: formatPageTitle(heading?.text ?? crumbs.at(-1), area),
    settled: true,
  };
}

const DIALOG = "[role='dialog'], [role='alertdialog'], dialog";
const BREADCRUMB = "nav[aria-label='breadcrumb' i]";
const PAGE_LOADING = "main [role='status'][aria-busy='true']";

export function readPageOutline(root: ParentNode): PageOutline {
  return {
    headings: [...root.querySelectorAll("h1")].map((element) => ({
      text: element.textContent ?? "",
      inDialog: element.closest(DIALOG) !== null,
    })),
    crumbs: [...root.querySelectorAll(`${BREADCRUMB} li`)].map((crumb) =>
      crumb.querySelector(
        ":scope > a, :scope > span:not([role='presentation'])",
      )?.textContent ?? ""
    ),
    loading: root.querySelector(PAGE_LOADING) !== null,
  };
}

export function readPageTitle(root: ParentNode): PageTitle {
  return titleFromOutline(readPageOutline(root));
}

export function titleWatchTargets(root: ParentNode): Element[] {
  const targets = [...root.querySelectorAll(`main, ${BREADCRUMB}`)].filter(
    (element, _, all) =>
      !all.some((other) => other !== element && other.contains(element)),
  );
  return targets;
}
