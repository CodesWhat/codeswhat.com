// Reports how much of the client components the Chromium browser tests exercise, and fails
// when a component drops below its floor. c8 only sees .ts and .mjs, so these .tsx files
// aren't in `npm run test:coverage`.
//
// Run through `npm run test:browser:coverage` (needs `npm run build:test`, which turns on
// browser source maps). Pipeline: client-coverage-hook.mjs writes per-chunk execution counts,
// this script maps them through each chunk's source map to .tsx lines and positions, then
// parses each .tsx with Babel to find the lines and branch arms that should have run.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(path.join(process.cwd(), "package.json"));
const { parse } = require("@babel/parser");
const { FlattenMap, eachMapping } = require("@jridgewell/trace-mapping");

// Floors are minimum covered counts, set to what the suite measured when they were last
// raised. Any drop fails. When a component's code changes, rerun the report and move the
// floor to match; a higher number is always fine to commit.
const FLOORS = {
  EmailSignupForm: { lines: 262, arms: 81 },
  ThemeToggle: { lines: 15, arms: 5 },
  SupportLink: { lines: 4, arms: 1 },
  SupportNavLink: { lines: 12, arms: 3 },
  TrackedCtaLink: { lines: 11, arms: 2 },
};

const coverageDir = process.env.CLIENT_COVERAGE_DIR;
if (!coverageDir) throw new Error("CLIENT_COVERAGE_DIR is not set");

const staticDir = path.join(".next", "static");
const components = Object.keys(FLOORS);

// Sum the per-chunk counts from every process the hook wrote.
const chunkCounts = {};
for (const file of readdirSync(coverageDir).filter((name) => name.endsWith(".json"))) {
  const chunks = JSON.parse(readFileSync(path.join(coverageDir, file), "utf8"));
  for (const [chunk, counts] of Object.entries(chunks)) {
    if (!chunkCounts[chunk]) chunkCounts[chunk] = counts;
    else for (let i = 0; i < counts.length; i++) chunkCounts[chunk][i] += counts[i];
  }
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

// component -> "line:column" in the .tsx -> highest execution count of any mapped position
const positionHits = Object.fromEntries(components.map((name) => [name, new Map()]));

for (const [chunk, counts] of Object.entries(chunkCounts)) {
  const js = readFileSync(path.join(staticDir, chunk), "utf8");
  const mapName = /sourceMappingURL=(\S+)/.exec(js)?.[1].split("/").pop();
  let sourceMap;
  try {
    sourceMap = readFileSync(path.join(staticDir, "chunks", mapName), "utf8");
  } catch {
    continue; // no source map for this chunk, so it can't hold a component we can attribute
  }
  if (!components.some((name) => sourceMap.includes(`${name}.tsx`))) continue;
  const starts = lineStarts(js);
  eachMapping(new FlattenMap(JSON.parse(sourceMap)), (mapping) => {
    const name = components.find((c) => mapping.source?.endsWith(`/catalogue/${c}.tsx`));
    if (!name) return;
    const key = `${mapping.originalLine}:${mapping.originalColumn}`;
    const count = counts[starts[mapping.generatedLine - 1] + mapping.generatedColumn] ?? 0;
    positionHits[name].set(key, Math.max(positionHits[name].get(key) ?? 0, count));
  });
}

// Calls visit on every AST node under (and including) node.
function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
  } else if (node && typeof node === "object" && typeof node.type === "string") {
    visit(node);
    for (const [key, child] of Object.entries(node)) {
      if (key !== "loc" && child && typeof child === "object") walk(child, visit);
    }
  }
}

// The branch arms of a node: the code that runs only when one side of a branch is taken.
function armsOf(node) {
  switch (node.type) {
    case "IfStatement":
      return [node.consequent, node.alternate];
    case "ConditionalExpression":
      return [node.consequent, node.alternate];
    case "LogicalExpression":
      return [node.right];
    case "AssignmentExpression":
      return node.operator === "??=" ? [node.right] : [];
    case "CatchClause":
      return [node.body];
    case "ArrowFunctionExpression":
    case "FunctionExpression":
    case "FunctionDeclaration":
      return [node.body];
    default:
      return [];
  }
}

function analyze(name) {
  const source = readFileSync(path.join("components", "catalogue", `${name}.tsx`), "utf8");
  const ast = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] });
  const starts = lineStarts(source);
  const points = [...positionHits[name]].map(([key, count]) => {
    const [line, column] = key.split(":").map(Number);
    return { line, count, offset: starts[line - 1] + column };
  });

  // A line counts if any mapped position on it exists; it's covered if any ran.
  const lineCounts = new Map();
  for (const p of points) lineCounts.set(p.line, Math.max(lineCounts.get(p.line) ?? 0, p.count));

  // An arm is covered if the first mapped position inside it ran. No mapped position
  // means the compiler dropped it, so it's left out of the totals.
  const arms = [];
  walk(ast, (node) => {
    for (const arm of armsOf(node)) {
      if (!arm) continue;
      const start = arm.type === "BlockStatement" ? (arm.body[0] ?? arm) : arm;
      const first = points
        .filter((p) => p.offset >= start.start && p.offset < start.end)
        .sort((a, b) => a.offset - b.offset)[0];
      if (first) arms.push({ line: arm.loc.start.line, count: first.count });
    }
  });

  return {
    linesTotal: lineCounts.size,
    linesCovered: [...lineCounts.values()].filter((count) => count > 0).length,
    uncoveredLines: [...lineCounts]
      .filter(([, count]) => count === 0)
      .map(([line]) => line)
      .sort((a, b) => a - b),
    armsTotal: arms.length,
    armsCovered: arms.filter((arm) => arm.count > 0).length,
    uncoveredArms: arms.filter((arm) => arm.count === 0).map((arm) => arm.line),
  };
}

const failures = [];
for (const name of components) {
  const result = analyze(name);
  if (result.linesTotal === 0) {
    failures.push(
      `${name}: no coverage data (are browser source maps on? run npm run build:test first)`,
    );
    console.log(`${name}: no coverage data`);
    continue;
  }
  console.log(
    `${name}: lines ${result.linesCovered}/${result.linesTotal}, arms ${result.armsCovered}/${result.armsTotal}, ` +
      `uncovered lines: ${result.uncoveredLines.join(",") || "none"}, ` +
      `uncovered arms at lines: ${result.uncoveredArms.join(",") || "none"}`,
  );
  const floor = FLOORS[name];
  if (result.linesCovered < floor.lines) {
    failures.push(`${name}: ${result.linesCovered} lines covered, floor is ${floor.lines}`);
  }
  if (result.armsCovered < floor.arms) {
    failures.push(`${name}: ${result.armsCovered} branch arms covered, floor is ${floor.arms}`);
  }
}

if (failures.length > 0) {
  console.error(`\nClient component coverage is under its floor:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
