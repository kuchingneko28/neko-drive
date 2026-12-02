import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  globalIgnores(["dist"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      // shadcn-style ui files export variants alongside components.
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
    },
  },
  {
    files: ["src/components/ui/**/*.tsx"],
    rules: {
      // shadcn ui files are vendored; variant exports are intentional.
      "react-refresh/only-export-components": "off",
    },
  },
  {
    files: ["src/context/**/*.tsx"],
    rules: {
      // Context files intentionally export both a provider and its hook.
      "react-refresh/only-export-components": "off",
    },
  },
]);
