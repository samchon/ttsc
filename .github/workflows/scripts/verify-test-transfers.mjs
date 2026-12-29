import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { unitPopulation } from "../../../tests/utils/src/internal/unitPopulation.ts";
import { isMainModule } from "./is-main-module.mjs";

// The ordinary runners produce these records on actual entry and settlement.
// The migration ledger supplies only the identities that must appear.
const repository = fileURLToPath(new URL("../../../", import.meta.url));

/** Judge the records under `root` against a ledger, and return the report. */
export function verifyTestTransfers(
  root,
  expected,
  skips = unitPopulation.skips,
) {
  const failures = [];
  const report = {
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
        // Only Go's JSON events are test records; skip any other line.
        if (!line.startsWith("{")) return [];
        try {
          return [JSON.parse(line)];
        } catch (error) {
          failures.push(`Invalid runner output in ${file}: ${error.message}`);
          return [];
        }
      });
  }

  function verify(label, rows, start, pass, action, identify) {
    const actions = rows.map(action);
    const failure =
      actions.length !== 2 || actions[0] !== start || actions[1] !== pass
        ? `expected ${start} followed by ${pass}, observed ${actions.join(", ") || "no records"}`
        : identify?.(rows[0], rows[1]);
    if (failure !== undefined) failures.push(`${label}: ${failure}`);
    return {
      entered: rows.filter((_, index) => actions[index] === start),
      outcomes: rows.filter((_, index) => actions[index] !== start),
    };
  }

  {
    const target = "7.1";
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
  let traceFiles = [];
  if (fs.existsSync(traceRoot)) {
    traceFiles = fs.readdirSync(traceRoot);
  } else if (expected.typescript.length > 0) {
    failures.push(`Missing runner output ${traceRoot}`);
  }
  for (const file of traceFiles) {
    if (file.endsWith(".jsonl.integrity"))
      failures.push(`Incomplete trace ${file}`);
    if (!file.endsWith(".jsonl")) continue;
    for (const row of readRows(path.join(traceRoot, file))) {
      if (!["test-invocation", "test-result"].includes(row.event)) continue;
      if (
        row.schema !== 1 ||
        typeof row.instance !== "string" ||
        !Number.isSafeInteger(row.writerPid) ||
        row.writerPid < 1 ||
        file !== `${row.writerPid}-${row.instance}.jsonl` ||
        !Number.isSafeInteger(row.sequence) ||
        row.sequence < 1 ||
        typeof row.invocation !== "string" ||
        !row.invocation.startsWith(`${row.instance}:`) ||
        typeof row.data?.file !== "string" ||
        !path.isAbsolute(row.data.file)
      ) {
        failures.push(`Invalid test event identity in ${file}`);
        continue;
      }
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
    // The runner has already failed a skip that its list does not name.
    const skipped = skips[path.basename(file, ".ts")]?.includes(
      process.platform,
    );
    report.typescript[file] = verify(
      file,
      typescript.get(file) ?? [],
      "test-invocation",
      skipped ? "test-result:skipped" : "test-result:returned",
      (row) =>
        row.event === "test-invocation"
          ? row.event
          : `${row.event}:${row.data.outcome}`,
      (invocation, outcome) => {
        if (
          invocation.instance !== outcome.instance ||
          invocation.writerPid !== outcome.writerPid ||
          invocation.invocation !== outcome.invocation
        )
          return "invocation and result are from different calls";
        if (invocation.sequence >= outcome.sequence)
          return "result sequence does not follow its invocation";
      },
    );
  }

  return report;
}

if (isMainModule(import.meta.url, process.argv[1], import.meta.main)) {
  const root = process.env.RUNNER_TEMP;
  assert(path.isAbsolute(root ?? ""), "RUNNER_TEMP must be absolute");
  const ledger = fs.readFileSync(
    path.join(repository, "tests/test-e2e/migration/unit-transfers.json"),
  );
  const report = {
    checkout: execFileSync(
      "git",
      ["--no-optional-locks", "rev-parse", "HEAD"],
      {
        cwd: repository,
        encoding: "utf8",
      },
    ).trim(),
    run: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT,
    host: `${process.platform}-${process.arch}`,
    node: process.versions.node,
    ledger: createHash("sha256").update(ledger).digest("hex"),
    ...verifyTestTransfers(root, JSON.parse(ledger.toString("utf8"))),
  };
  fs.writeFileSync(
    path.join(root, "test-unit-transfers.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  if (report.failures.length) throw new Error(report.failures.join("\n"));
  console.log(
    `Verified migrated unit outcomes on ${report.host} at ${report.checkout}`,
  );
}
