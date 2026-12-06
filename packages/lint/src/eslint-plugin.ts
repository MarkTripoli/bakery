import type { ESLint, Rule } from "eslint";
import contractQuality from "../../../scripts/lint/contract-quality.ts";

type ContractRule = (typeof contractQuality.rules)[string];

function asEslintRule(rule: ContractRule): Rule.RuleModule {
  return {
    meta: { type: "problem", schema: [] },
    create(context) {
      return rule.create({
        filename: context.filename,
        report: ({ node, message, hint }) =>
          context.report({
            node: node as Rule.Node,
            message: `${message} ${hint}`,
          }),
      }) as Rule.RuleListener;
    },
  };
}

const plugin: ESLint.Plugin = {
  meta: { name: contractQuality.name },
  rules: Object.fromEntries(
    Object.entries(contractQuality.rules).map((
      [name, rule],
    ) => [name, asEslintRule(rule)]),
  ),
};

export const contractQualityRules = {
  [`${contractQuality.name}/described-zod-schema`]: "error",
  [`${contractQuality.name}/no-client-server-import`]: "error",
} as const;

export const pluginName = contractQuality.name;

export default plugin;
