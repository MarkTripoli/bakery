const ROUTER_PATH = /^\/(?!\/)[^?#]*$/;

export function isRouterPath(href: string): boolean {
  return ROUTER_PATH.test(href);
}
