import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import type { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";

type RepositoryCheckHosts = z.output<
  typeof contractSchemas.RepositoryCheckHosts
>;
type RepositoryCheckHostsPut = z.output<
  typeof contractSchemas.RepositoryCheckHostsPut
>;

export function getRepositoryCheckHosts(
  _context: ActionContext,
): Promise<RepositoryCheckHosts> {
  return Promise.reject(new StandardError({ code: "RESOURCE_NOT_FOUND" }));
}

export function putRepositoryCheckHosts(
  _context: ActionContext,
  _input: RepositoryCheckHostsPut,
): Promise<RepositoryCheckHosts> {
  return Promise.reject(new StandardError({ code: "RESOURCE_NOT_FOUND" }));
}
