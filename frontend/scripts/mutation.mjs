// Runs the Stryker targets from stryker.config.mjs: all of them, or the names given as
// arguments. A failing target does not stop the later ones; the exit code is non-zero if any failed.
//   npm run test:mutation              all targets
//   npm run test:mutation -- posthog   one target
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";

process.env.STRYKER_LIST_TARGETS = "1";
const { targets } = await import("../stryker.config.mjs");
delete process.env.STRYKER_LIST_TARGETS;

const names = process.argv.slice(2);
const unknown = names.filter((name) => !Object.hasOwn(targets, name));
if (unknown.length > 0) {
  console.error(
    `Unknown mutation target: ${unknown.join(", ")}. Known targets: ${Object.keys(targets).join(", ")}.`,
  );
  process.exit(2);
}
const selected = names.length > 0 ? names : Object.keys(targets);

const reportFor = (name) => new URL(`../reports/mutation/${name}.json`, import.meta.url);

// Same score Stryker prints: killed and timed-out mutants over all valid mutants.
function score(name) {
  const path = reportFor(name);
  if (!existsSync(path)) return undefined;
  const counts = { total: 0, detected: 0 };
  for (const file of Object.values(JSON.parse(readFileSync(path, "utf8")).files)) {
    for (const mutant of file.mutants) {
      if (["Ignored", "CompileError", "RuntimeError"].includes(mutant.status)) continue;
      counts.total += 1;
      if (mutant.status === "Killed" || mutant.status === "Timeout") counts.detected += 1;
    }
  }
  return { ...counts, percent: counts.total ? (counts.detected / counts.total) * 100 : 100 };
}

const rows = [];
for (const name of selected) {
  console.log(`\n=== mutation target: ${name} ===`);
  // A run that dies before writing its report must not show the last run's score.
  rmSync(reportFor(name), { force: true });
  const started = Date.now();
  const run = spawnSync("npx", ["stryker", "run"], {
    stdio: "inherit",
    env: { ...process.env, MUTATION_TARGET: name },
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  const result = score(name);
  rows.push({ name, ok: run.status === 0, seconds, result, break: targets[name].break });
}

const lines = [
  "| Target | Score | Mutants | Break | Result | Time |",
  "| --- | --- | --- | --- | --- | --- |",
  ...rows.map((row) => {
    const percent = row.result ? `${row.result.percent.toFixed(2)}%` : "n/a";
    const total = row.result ? row.result.total : "n/a";
    return `| ${row.name} | ${percent} | ${total} | ${row.break}% | ${row.ok ? "pass" : "FAIL"} | ${row.seconds}s |`;
  }),
];
console.log(`\n${lines.join("\n")}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Mutation testing\n\n${lines.join("\n")}\n`);
}
process.exit(rows.every((row) => row.ok) ? 0 : 1);
