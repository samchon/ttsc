import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The ordinary runners produce these records on actual entry and settlement.
// The migration ledger supplies only the identities that must appear.
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const expected = JSON.parse(
  fs.readFileSync(
    new URL(
      "tests/test-e2e/migration/unit-transfers.json",
      new URL("../../../", import.meta.url),
    ),
    "utf8",
  ),
);
const root = process.env.RUNNER_TEMP;
assert(path.isAbsolute(root ?? ""), "RUNNER_TEMP must be absolute");
const failures = [];
const report = {
  checkout: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim(),
  run: process.env.GITHUB_RUN_ID,
  attempt: process.env.GITHUB_RUN_ATTEMPT,
  host: `${process.platform}-${process.arch}`,
  node: process.versions.node,
  go: {},
  typescript: {},
  failures,
};

function readRows(file) {
  if (!fs.existsSync(file)) {
    failures.push(`Missing runner output ${file}`);
    return [];
  }
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .flatMap((line) => {
      // pnpm logs its script banner to the same stream as Go's JSON lines.
      if (!line.startsWith("{")) return [];
      try {
        return [JSON.parse(line)];
      } catch (error) {
        failures.push(`Invalid runner output in ${file}: ${error.message}`);
        return [];
      }
    });
}

function verify(label, rows, start, pass, action) {
  const entered = rows.filter((row) => action(row) === start);
  const outcomes = rows.filter((row) => action(row) !== start);
  if (
    entered.length !== 1 ||
    outcomes.length !== 1 ||
    action(outcomes[0]) !== pass
  )
    failures.push(
      `${label}: expected one ${start} and one ${pass}, observed ${rows.map(action).join(", ") || "no records"}`,
    );
  return { entered, outcomes };
}

for (const target of ["7.0", "7.1"]) {
  const go = new Map();
  for (const row of readRows(path.join(root, `go-${target}.jsonl`))) {
    if (!row.Test || !["run", "pass", "fail", "skip"].includes(row.Action))
      continue;
    const id = `${row.Package}/${row.Test}`;
    if (!go.has(id)) go.set(id, []);
    go.get(id).push(row);
  }
  report.go[target] = {};
  for (const [pkg, tests] of Object.entries(expected.go)) {
    for (const name of tests) {
      const id = `github.com/samchon/ttsc/packages/${pkg}/${name}`;
      report.go[target][id] = verify(
        `Go ${target} ${id}`,
        go.get(id) ?? [],
        "run",
        "pass",
        (row) => row.Action,
      );
    }
  }
}

const typescript = new Map();
const traceRoot = path.join(root, "test-unit-traces");
for (const file of fs.readdirSync(traceRoot, { throwIfNoEntry: false }) ?? []) {
  if (file.endsWith(".jsonl.integrity"))
    failures.push(`Incomplete trace ${file}`);
  if (!file.endsWith(".jsonl")) continue;
  for (const row of readRows(path.join(traceRoot, file))) {
    if (!["test-invocation", "test-result"].includes(row.event)) continue;
    const relative = path
      .relative(repository, row.data.file)
      .split(path.sep)
      .join("/");
    if (row.data.name !== path.basename(relative, ".ts")) continue;
    if (!typescript.has(relative)) typescript.set(relative, []);
    typescript.get(relative).push(row);
  }
}
for (const file of expected.typescript) {
  const result = verify(
    file,
    typescript.get(file) ?? [],
    "test-invocation",
    "returned",
    (row) => (row.event === "test-invocation" ? row.event : row.data.outcome),
  );
  if (result.entered[0]?.invocation !== result.outcomes[0]?.invocation)
    failures.push(`${file}: invocation and result are from different calls`);
  report.typescript[file] = result;
}

fs.writeFileSync(
  path.join(root, "test-unit-transfers.json"),
  JSON.stringify(report, null, 2) + "\n",
);
if (failures.length) throw new Error(failures.join("\n"));
console.log(
  `Verified migrated unit outcomes on ${report.host} at ${report.checkout}`,
);
