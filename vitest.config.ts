import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      include: ["src/**/*.ts", "examples/**/*.ts"],
      // The CLI entry point only runs as a child process (tests/cli.test.ts), which
      // in-process V8 coverage cannot observe. Its behaviour is covered end to end there.
      exclude: ["src/cli.ts"],
      reporter: ["text", "json-summary"],
      // A floor at the measured values, so coverage can only go up. Examples are
      // reported but not thresholded: two of them only run as processes, and
      // composition-relayer needs a funded key, so it is never run by the suite.
      thresholds: {
        "src/**": { statements: 91, branches: 80, functions: 92, lines: 92 },
      },
    },
  },
});
