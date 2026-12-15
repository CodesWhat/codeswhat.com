import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// Each target is one module (or one module's mutable region) and the narrowest test
// command that covers it: the command runs once per mutant, so extra suites cost time.
// break = the 2026-12-13 score rounded down to a whole percent, minus 2 points for
// timeout variation between machines (timeouts count as killed): 92.51 -> 90,
// 100 -> 98, 97.45 -> 95, 93.21 -> 91. metadata and analytics are from 2026-12-14:
// 97.87 -> 95, 91.84 -> 89. sprite is from 2026-12-15: 100 -> 98.
export const targets = {
  posthog: {
    mutate: ["lib/posthog-privacy.ts"],
    command:
      "node --experimental-strip-types --test test/posthog.test.ts test/posthog-privacy.property.test.ts",
    break: 90,
  },
  support: {
    mutate: ["lib/support.ts"],
    command:
      "node --experimental-strip-types --test test/support.test.ts test/support.property.test.ts",
    break: 98,
  },
  csp: {
    mutate: ["csp-adapter.mjs"],
    command: "node --test test/csp-adapter.test.mjs test/csp-adapter.property.test.mjs",
    break: 95,
  },
  subscribe: {
    // The disposable-domain list in route.ts is fenced off with Stryker disable/restore comments.
    mutate: ["app/api/subscribe/route.ts"],
    command: pkg.scripts["test:subscribe"],
    break: 91,
  },
  metadata: {
    // What search engines and other crawlers read.
    mutate: ["lib/project-schema.ts", "lib/project-meta.ts", "lib/llms.ts", "lib/security-txt.ts"],
    command:
      "node --experimental-strip-types --test test/metadata.test.ts test/metadata.property.test.ts test/security-txt.property.test.ts test/support.test.ts test/routes.test.ts test/sitemap.test.ts",
    break: 95,
  },
  analytics: {
    mutate: ["instrumentation-client.ts", "lib/analytics.ts"],
    command:
      "node --experimental-strip-types --test test/analytics.test.ts test/posthog-instrumentation.test.mjs",
    break: 89,
  },
  sprite: {
    // The row-run encoder and scale rule behind the catalogue sprites.
    mutate: ["components/catalogue/sprite-paths.ts"],
    command: "node --experimental-strip-types --test test/sprite-paths.property.test.ts",
    break: 98,
  },
};

function resolveConfig(name) {
  const target = Object.hasOwn(targets, name ?? "") ? targets[name] : undefined;
  if (!target) {
    throw new Error(
      `Set MUTATION_TARGET to one of: ${Object.keys(targets).join(", ")} ` +
        `(got ${name === undefined ? "nothing" : JSON.stringify(name)}).`,
    );
  }
  return {
    testRunner: "command",
    commandRunner: { command: target.command },
    mutate: target.mutate,
    coverageAnalysis: "off",
    concurrency: 2,
    timeoutMS: 20000,
    tempDirName: ".stryker-tmp",
    cleanTempDir: true,
    // tsconfig.json must stay out of the sandbox: Stryker's TypeScript preprocessor
    // crashes on the installed typescript when it finds one.
    ignorePatterns: ["tsconfig.json", ".next", "coverage", "reports", "public"],
    reporters: ["clear-text", "json"],
    jsonReporter: { fileName: `reports/mutation/${name}.json` },
    thresholds: { high: 95, low: 90, break: target.break },
  };
}

// scripts/mutation.mjs sets STRYKER_LIST_TARGETS to read `targets` without picking one.
export default process.env.STRYKER_LIST_TARGETS ? {} : resolveConfig(process.env.MUTATION_TARGET);
