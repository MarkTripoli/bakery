import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import plugin, {
  contractQualityRules,
  pluginName,
} from "./src/eslint-plugin.ts";

const sourceFiles = ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"];

export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.generated/**",
      "apps/web/public/theme-bootstrap.js",
      "apps/desktop/web/foundations/**",
      "apps/desktop/web/fonts/**",
      "docs/technical-design/redesign-mocks/site/**",
    ],
  },
  {
    files: sourceFiles,
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: "off",
    },
    plugins: { [pluginName]: plugin, "@typescript-eslint": tsPlugin },
    rules: {
      ...js.configs.recommended.rules,
      ...tsPlugin.configs["eslint-recommended"].overrides[0].rules,
      ...tsPlugin.configs.recommended.rules,
      "no-eval": ["error", { allowIndirect: true }],
      "no-var": "error",
      "prefer-const": "error",
      "require-await": "error",
      "no-undef": "off",
      "no-empty-pattern": ["error", { allowObjectPatternsAsParameters: true }],
      "no-useless-escape": "off",
      "no-useless-assignment": "off",
      "no-unexpected-multiline": "off",
      "no-irregular-whitespace": [
        "error",
        { skipRegExps: true, skipStrings: true, skipTemplates: true },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
      ...contractQualityRules,
    },
  },
  {
    files: ["apps/desktop/src-tauri/src/probe.js"],
    rules: { "no-eval": "off" },
  },
  {
    files: [
      "apps/web/tests/helpers/page-health.ts",
      "tests/integration/notification-producers_test.ts",
      "tests/unit/mentions-state_test.ts",
      "tests/unit/web-task-timeline_test.ts",
    ],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    files: [
      "apps/web/src/pages/projects/project-state.ts",
      "apps/worker/src/plugin-job-code.ts",
      "packages/contracts/src/library-packages.ts",
    ],
    rules: { "no-control-regex": "off" },
  },
  {
    files: [
      "tests/helpers/review-repair/decision-cases.ts",
      "tests/helpers/review-repair/independence-cases.ts",
      "tests/unit/implement-the-bounded-workflow-compiler-and-typed-expression-grammar_test.ts",
      "tests/unit/workflow-interpreter-state-boundary_test.ts",
    ],
    rules: { "no-sparse-arrays": "off" },
  },
  {
    files: ["tests/unit/bounded-telemetry-export_test.ts"],
    rules: { "require-await": "off" },
  },
];
