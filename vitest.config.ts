import { defineConfig } from "vitest/config";

// Every test starts its own server and its own in-memory database, which can take a few seconds
// when all the test files run at once. So the time limits are generous.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
});
