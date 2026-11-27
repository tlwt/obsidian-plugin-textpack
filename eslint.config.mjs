// Lint with Obsidian's official rules (eslint-plugin-obsidianmd), the same checks the plugin review uses.
import tseslint from "typescript-eslint";
import obsidianmd from "eslint-plugin-obsidianmd";

export default tseslint.config(
  { ignores: ["main.js", "node_modules/**", "tests/**", "esbuild.config.mjs", "version-bump.mjs", "eslint.config.mjs", "jest.config.js"] },
  ...obsidianmd.configs.recommended,
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { project: "./tsconfig.json" },
    },
  }
);
