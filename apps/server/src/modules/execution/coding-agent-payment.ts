import { StandardError } from "@bakery/contracts/http";
import { CODING_AGENT_COMPONENT_KEYS } from "@bakery/contracts/coding-agents";

export const CODING_AGENT_PAYMENT_METHODS: Readonly<
  Record<string, readonly string[]>
> = Object.freeze({
  [CODING_AGENT_COMPONENT_KEYS.claude_code]: Object.freeze([
    "subscription",
    "api_metered",
  ]),
  [CODING_AGENT_COMPONENT_KEYS.codex]: Object.freeze([
    "subscription",
    "api_metered",
  ]),
  [CODING_AGENT_COMPONENT_KEYS.pi]: Object.freeze(["api_metered", "local"]),
});

/** The billing routes a component accepts; empty when it is not a coding agent. */
export function paymentMethodsOf(componentKey: string): readonly string[] {
  return CODING_AGENT_PAYMENT_METHODS[componentKey] ?? [];
}

/**
 * Whether a binding's billing route is one its component accepts. A component
 * that is not a known coding agent accepts no route.
 */
export function paymentMethodSupported(
  componentKey: string,
  billingRoute: string,
): boolean {
  return paymentMethodsOf(componentKey).includes(billingRoute);
}

/**
 * Refuses a new or changed binding whose route its coding agent does not accept,
 * as a VALIDATION_FAILED issue on billingRoute coded payment_method_unsupported.
 * Existing bindings are never refused on read; they show as unsupported instead.
 */
export function requirePaymentMethodSupported(
  componentKey: string,
  billingRoute: string,
): void {
  if (!paymentMethodSupported(componentKey, billingRoute)) {
    throw new StandardError({
      code: "VALIDATION_FAILED",
      params: {
        issues: [{
          path: ["billingRoute"],
          code: "payment_method_unsupported",
          message: "This coding agent does not accept this way of paying.",
        }],
      },
    });
  }
}
