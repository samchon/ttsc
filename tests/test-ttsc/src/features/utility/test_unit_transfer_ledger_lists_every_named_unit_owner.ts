import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies the unit transfer ledger lists every unit owner a migration record
 * names.
 *
 * A named owner outside the ledger has no receipt gate: it can skip on every
 * host, or be renamed or deleted, while CI stays green.
 *
 * 1. Collect the Go test and TypeScript unit names each migration record cites.
 * 2. Resolve every name to the tracked Go test or TypeScript file it names.
 * 3. Require each resolved unit owner, or a subtest of it, in the ledger.
 *
 * @evidence contracts/testing.md#behavioral-verification The test reads the tracked migration records, Go test sources and unit files, and compares them with the ledger the CI gate reads.
 * @evidence contracts/testing.md#independent-expectations The migration records name the owners independently of the ledger, and the tracked sources decide what each name resolves to.
 * @evidence contracts/testing.md#distinguishing-cases A Go name that resolves to no test, a unit owner missing from the ledger and an E2E file outside the unit gate are reported or admitted differently; a glob such as test_x_* is not a name.
 * @evidence contracts/testing.md#execution-ownership The ordinary test-ttsc runner owns this case; it reads the checkout and Git's tracked file list only.
 */
export function test_unit_transfer_ledger_lists_every_named_unit_owner(): void {
  const repository = fileURLToPath(new URL("../../../../../", import.meta.url));
  const migration = path.join(repository, "tests/test-e2e/migration");
  const ledger = JSON.parse(
    fs.readFileSync(path.join(migration, "unit-transfers.json"), "utf8"),
  ) as { go: Record<string, string[]>; typescript: string[] };
  const tracked = execFileSync("git", ["ls-files", "packages", "tests"], {
    cwd: repository,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);

  // One Git search reads the thousands of Go test files far faster than Node.
  const goPackages = new Map<string, string[]>();
  for (const line of execFileSync(
    "git",
    [
      "grep",
      "-E",
      String.raw`^func Test[A-Za-z0-9_]+\(t \*testing\.T\)`,
      "--",
      "packages/*_test.go",
    ],
    { cwd: repository, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  ).split("\n")) {
    const match = /^(packages\/.+)\/[^/]+_test\.go:func (Test\w+)\(/.exec(line);
    if (match === null) continue;
    const owner = match[1]!.slice("packages/".length);
    goPackages.set(match[2]!, [...(goPackages.get(match[2]!) ?? []), owner]);
  }
  const typescriptFiles = new Map<string, string[]>();
  for (const file of tracked.filter((file) => file.endsWith(".ts"))) {
    const name = path.posix.basename(file, ".ts");
    typescriptFiles.set(name, [...(typescriptFiles.get(name) ?? []), file]);
  }
  const unit = /^tests\/test-(?!e2e\/)[^/]+\/src\/features\//;

  const problems: string[] = [];
  for (const record of fs
    .readdirSync(migration)
    .filter((name) => name.endsWith(".md"))
    .sort()) {
    const text = fs.readFileSync(path.join(migration, record), "utf8");
    for (const [, name] of text.matchAll(/(?<![-\w])(Test[A-Z]\w*)/g)) {
      const owners = goPackages.get(name!);
      if (owners === undefined) {
        problems.push(`${record}: ${name} names no Go test`);
        continue;
      }
      for (const owner of owners) {
        const listed = ledger.go[owner] ?? [];
        if (
          !listed.some(
            (entry) => entry === name || entry.startsWith(name + "/"),
          )
        )
          problems.push(`${record}: ${owner} ${name} is not in the ledger`);
      }
    }
    for (const [, name] of text.matchAll(
      /(?<![-\w])(test_[a-z0-9_]+)(?![\w*])/g,
    )) {
      const files = typescriptFiles.get(name!);
      if (files === undefined) {
        problems.push(`${record}: ${name} names no TypeScript file`);
        continue;
      }
      for (const file of files.filter((file) => unit.test(file)))
        if (!ledger.typescript.includes(file))
          problems.push(`${record}: ${file} is not in the ledger`);
    }
  }
  assert.deepEqual([...new Set(problems)], []);
}
