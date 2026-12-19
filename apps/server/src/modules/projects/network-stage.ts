import {
  type ActionAuthorityRunner,
  type ActionContext,
  type ActionDefinition,
  ActionKind,
} from "@bakery/contracts/action-registry";
import {
  createNormalizedCommandMetadata,
  StandardError,
} from "@bakery/contracts/http";
import {
  claimCommandReplay,
  type CommandClaim,
  readCompletedCommandReplay,
  releaseCommandClaim,
} from "../../platform/command-replay.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";

const fetchedSlot = Symbol("projectsNetworkStage");

const DEFAULT_CLAIM_HOLD_MS = 60_000;

export type NetworkStage<Prepared, Fetched> = {
  prepare(context: ActionContext, input: unknown): Promise<Prepared>;
  fetch(prepared: Prepared, context: ActionContext): Promise<Fetched>;
};

export type NetworkStages = Readonly<
  Record<string, NetworkStage<unknown, unknown>>
>;

type FetchedContext<Fetched> = ActionContext & {
  [fetchedSlot]?: { value: Fetched };
};

type FirstPass<Prepared> =
  | { readonly replay: unknown }
  | { readonly prepared: Prepared; readonly claim: CommandClaim | null };

export function networkStage<Prepared, Fetched>(
  stage: NetworkStage<Prepared, Fetched>,
): NetworkStage<unknown, unknown> {
  return stage as NetworkStage<unknown, unknown>;
}

export function fetchedByNetworkStage<Fetched>(
  context: ActionContext,
): Fetched {
  const fetched = (context as FetchedContext<Fetched>)[fetchedSlot];
  if (fetched === undefined) throw new StandardError({ code: "INTERNAL" });
  return fetched.value;
}

async function runStaged(
  authority: ActionAuthorityRunner,
  stage: NetworkStage<unknown, unknown>,
  replayed: boolean,
  action: ActionDefinition,
  context: ActionContext,
  input: unknown,
  next: (context: ActionContext) => Promise<unknown>,
): Promise<unknown> {
  const metadata = replayed && action.policy.type === ActionKind.Command
    ? createNormalizedCommandMetadata(
      action,
      context.request,
      context.params,
      input,
    )
    : null;
  const first = await authority.run(
    action,
    context,
    input,
    async (authorized): Promise<FirstPass<unknown>> => {
      if (metadata === null) {
        return {
          prepared: await stage.prepare(authorized, input),
          claim: null,
        };
      }
      const replay = await readCompletedCommandReplay({
        context: authorized,
        metadata,
        input,
      });
      if (replay) return { replay };
      const prepared = await stage.prepare(authorized, input);
      const claim = await claimCommandReplay({
        context: authorized,
        metadata,
        input,
        holdMs: action.requestDeadlineMs ?? DEFAULT_CLAIM_HOLD_MS,
      });
      return { prepared, claim };
    },
  ) as FirstPass<unknown>;
  if ("replay" in first) return first.replay;
  const { claim } = first;
  const release = (authorized: ActionContext) =>
    claim === null ? Promise.resolve() : releaseCommandClaim(
      requireWorkTransaction(authorized).transaction,
      claim,
    );
  try {
    context.signal.throwIfAborted();
    const value = await stage.fetch(first.prepared, context);
    return await authority.run(action, context, input, async (authorized) => {
      await release(authorized);
      return await next(
        Object.assign(authorized, {
          [fetchedSlot]: { value },
        }) as FetchedContext<unknown>,
      );
    });
  } catch (error) {
    if (claim !== null) {
      await authority.run(action, context, input, release).catch(() =>
        undefined
      );
    }
    throw error;
  }
}

export function createNetworkStageAuthorityRunner(
  authority: ActionAuthorityRunner,
  stages: NetworkStages,
  replayed: boolean,
): ActionAuthorityRunner {
  return {
    run(action, context, input, next) {
      const stage = Object.hasOwn(stages, action.name)
        ? stages[action.name]
        : undefined;
      if (stage === undefined) {
        return authority.run(action, context, input, next);
      }
      return runStaged(
        authority,
        stage,
        replayed,
        action,
        context,
        input,
        next,
      );
    },
  };
}
