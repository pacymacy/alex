import js from "@eslint/js";
import globals from "globals";

export default [
  js.configs.recommended,
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: { ecmaVersion: 2024 },
    rules: {
      "no-shadow": "error",
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }],
      "no-unreachable-loop": "error",
      "no-self-compare": "error",
      "no-new-wrappers": "error",
      "no-return-assign": "error",
      "no-useless-return": "error"
    }
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    ignores: ["src/journal/render.js"],
    languageOptions: { globals: globals.node }
  },
  {
    files: ["src/journal/render.js"],
    languageOptions: { sourceType: "script", globals: globals.browser }
  }
];
