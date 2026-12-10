import { defineConfig, globalIgnores } from "eslint/config";
import next from "@next/eslint-plugin-next";

const eslintConfig = defineConfig([
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
  {
    files: ["**/*.{js,mjs,cjs,jsx}"],
    extends: [next.configs["core-web-vitals"]],
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
]);

export default eslintConfig;
