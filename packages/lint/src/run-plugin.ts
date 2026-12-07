import tsParser from "@typescript-eslint/parser";
import { Linter } from "eslint";
import plugin, { contractQualityRules, pluginName } from "./eslint-plugin.ts";

export type PluginDiagnostic = {
  readonly id: string;
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
};

const linter = new Linter({ configType: "flat", cwd: "/" });

const config: Linter.Config[] = [{
  files: ["**/*.ts", "**/*.tsx"],
  languageOptions: {
    parser: tsParser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
  linterOptions: { noInlineConfig: true },
  plugins: { [pluginName]: plugin },
  rules: contractQualityRules,
}];

export function runContractQuality(
  filename: string,
  source: string,
): PluginDiagnostic[] {
  const messages = linter.verify(source, config, { filename });
  const fatal = messages.find((message) => message.fatal);
  if (fatal) throw new Error(`${filename}: ${fatal.message}`);
  return messages.filter((message) =>
    message.ruleId?.startsWith(`${pluginName}/`)
  ).map((message) => {
    return {
      id: message.ruleId ?? "",
      message: message.message,
      line: message.line,
      column: message.column,
      endLine: message.endLine ?? message.line,
      endColumn: message.endColumn ?? message.column,
    };
  });
}
