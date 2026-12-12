import { defineConfig, globalIgnores } from "eslint/config";
import next from "@next/eslint-plugin-next";
import babel from "next/dist/compiled/babel/eslint-parser.js";

const eslintConfig = defineConfig([
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,tsx}"],
    extends: [next.configs["core-web-vitals"]],
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      // Use Next's bundled TypeScript parser and let ESLint 10 manage scopes.
      parser: { meta: babel.meta, parse: babel.parse },
      parserOptions: {
        requireConfigFile: false,
        babelOptions: { configFile: false, babelrc: false, parserOpts: { plugins: ["typescript"] } },
      },
    },
  },
  {
    files: ["**/*.tsx"],
    languageOptions: {
      parserOptions: { babelOptions: { parserOpts: { plugins: ["typescript", "jsx"] } } },
    },
  },
]);

export default eslintConfig;
