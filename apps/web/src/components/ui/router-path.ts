export type RouterTarget = {
  readonly to: string;
  readonly search: string;
  readonly hash: string;
};

export function routerTarget(href: string): RouterTarget | null {
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  const hashAt = href.indexOf("#");
  const beforeHash = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : href.slice(hashAt + 1);
  const searchAt = beforeHash.indexOf("?");
  const to = searchAt === -1 ? beforeHash : beforeHash.slice(0, searchAt);
  const search = searchAt === -1 ? "" : beforeHash.slice(searchAt);
  return { to, search, hash };
}
