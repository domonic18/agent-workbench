import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "node_modules/**",
      "workspace/**",
      ".dsh-smoke/**",
      // 计划区不入库,本机可有 spike 代码与本机路径,不参与 lint
      "docs/plan/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // 插件与运维脚本直接跑 Node,不参与 tsc;补齐 Node 运行时全局
    files: ["plugins/**/*.js", "scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
      },
    },
  },
  {
    // aw-plugin-agents 的宿主路由与 SSE 用到 Node 提供的 Web 全局
    files: ["plugins/aw-plugin-agents/**/*.js"],
    languageOptions: {
      globals: {
        Response: "readonly",
        Request: "readonly",
        Headers: "readonly",
        fetch: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        ReadableStream: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
        AbortController: "readonly",
        AbortSignal: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        structuredClone: "readonly",
      },
    },
  },
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      eqeqeq: ["error", "always"],
      "no-console": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
);
