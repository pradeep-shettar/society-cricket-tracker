import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // One shared local D1 per file; keep files sequential to stay light on CI.
    fileParallelism: false,
  },
});
