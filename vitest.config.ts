import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  test: {
    environment: "node",
    environmentMatchGlobs: [["tests/ui/**/*.test.tsx", "jsdom"]],
    setupFiles: ["./tests/ui/setup.ts"],
    reporters: ["dot"],
    exclude: ["**/node_modules/**", "**/dist/**", "experiments/**"],
  },
});
