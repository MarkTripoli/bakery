import tsParser from "@typescript-eslint/parser";
import plugin, {
  contractQualityRules,
  pluginName,
} from "./src/eslint-plugin.ts";

export default [
  { ignores: ["**/node_modules/**", "**/dist/**", "**/.generated/**"] },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: "off",
    },
    plugins: { [pluginName]: plugin },
    rules: contractQualityRules,
  },
];
