import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import n from "eslint-plugin-n";
import { FlatCompat } from "@eslint/eslintrc";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({ baseDirectory: __dirname });

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "web/.next/**",
      "web/public/**",
      "chrxmee-ai/conversations/**",
      "chrxmee-ai/binary/**",
      "chrxmee-ai/pfps/**",
      "**/next-env.d.ts",
    ],
  },
  {
    files: ["chrxmee-ai/**/*.js"],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      globals: { ...globals.node },
    },
    plugins: { n },
    rules: {
      ...js.configs.recommended.rules,
      "no-unused-vars": "warn",
      "no-empty": ["warn", { allowEmptyCatch: true }],
      "no-case-declarations": "warn",
      "no-control-regex": "off",
      "no-prototype-builtins": "warn",
      "no-useless-escape": "warn",
      "no-fallthrough": "warn",
      "no-async-promise-executor": "warn",
    },
  },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: ["chrxmee-ai/**/*.ts"],
    languageOptions: {
      ...config.languageOptions,
      globals: { ...globals.node },
    },
    rules: {
      ...config.rules,
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-require-imports": "off",
    },
  })),
  ...compat.extends("next/core-web-vitals", "next/typescript").map((config) => ({
    ...config,
    files: ["web/**/*.{js,mjs,ts,tsx}"],
    rules: {
      ...config.rules,
      "@typescript-eslint/no-explicit-any": "warn",
    },
  })),
);
