import fs from "node:fs";
import path from "node:path";

import { inspectScenarioOwnership } from "../../../utils/src/inspectScenarioOwnership";

/**
 * Require a legacy batch registration for every newly selected feature file.
 *
 * #1731 restored 185 scenarios that were present but unreachable. Keep the
 * baseline's already dormant case files visible until their transfers have
 * executable owners. Only the actual legacy roots can claim this population.
 *
 * @evidence contracts/common.md#principled-implementation Derives roots from the runner and candidates from the feature tree. Named calls and reviewed callback arguments establish source ownership. Baseline holes remain visible without claiming execution.
 * @evidence contracts/common.md#clear-and-simple-design Packages an authored registration index for the migration review and checks it before batch selection. Runtime settlement remains a separate observation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The baseline exception applies to exact pre-existing case paths only. New missing references fail, and dormant files cannot claim live coverage.
 * @evidence contracts/common.md#meaningful-documentation Identifies the prior discovery failure and why source discovery and executed outcomes are recorded separately.
 * @evidence contracts/portability.md#os-neutral-implementation Node joins native paths and converts rows to slash-separated relative names without folding filesystem identity.
 * @evidence contracts/performance.md#efficient-algorithms One source walk reads each TypeScript module once. The source index shares one parse and binding graph among selected roots.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation checks its actual source tree. No prior result substitutes for discovery.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Synchronous reads hold no open handle after return. Returned rows retain path and owner strings, not ASTs.
 */
export function assertScenarioOwnership(
  source: string,
  entries: readonly string[],
): { file: string; owners: string[] }[] {
  const pathKey = (file: string): string =>
    path.relative(source, file).split(path.sep).join("/");
  const baseline = new Set(
    fs
      .readFileSync(
        path.join(source, "..", "migration", "legacy-unregistered.txt"),
        "utf8",
      )
      .split(/\r?\n/)
      .filter((line) => line.startsWith("features/")),
  );
  const files = listTypeScript(source);
  const scenarios = new Set(
    files.filter(
      (file) =>
        pathKey(file).startsWith("features/") &&
        /^(case|test)_\w+\.ts$/.test(path.basename(file)),
    ),
  );
  const owners = inspectScenarioOwnership({
    sources: new Map(
      files.map((file) => [file, fs.readFileSync(file, "utf8")]),
    ),
    entries: entries.map((file) => ({
      file,
      name: path.basename(file, ".ts"),
    })),
    scenarios,
    registrations: [
      {
        file: "features/test_e2e_scenarios_batch.ts",
        callee: "receipts.run",
        argument: 1,
      },
      {
        file: "features/test_e2e_evidence.ts",
        callee: "Scenarios.collect",
        argument: 1,
      },
      {
        file: "batch/nativeCompilerTopologyCorpus.ts",
        callee: "capture",
        argument: 1,
      },
      {
        file: "features/test_e2e_esbuild_batch.ts",
        callee: "E2eProcessTrace.spawnSync",
        argument: 1,
        worker: true,
      },
      // The mapped table keeps the authored run functions. The assembler
      // invokes them after staging each profile on the owned root.
      {
        file: "features/ttsc/ttsx-runtime/test_commonjs_runtime_corpus_preserves_source_ownership_across_project_profiles.ts",
        callee: "runCanonicalRuntimeProfiles",
        argument: 1,
      },
      {
        file: "internal/ttsc/internal/runtime-canonical-language-profiles.ts",
        callee: "profiles.push",
        argument: 0,
      },
    ].map((site) => ({ ...site, file: path.join(source, site.file) })),
    workers: new Map([
      [
        "tests/test-e2e/src/batch/nativeCompilerTopologyCorpus.ts",
        {
          file: path.join(source, "batch", "nativeCompilerTopologyCorpus.ts"),
          name: "nativeCompilerTopologyCorpus",
        },
      ],
    ]),
  });
  const inventory = [...scenarios].sort().map((file) => ({
    file: pathKey(file),
    owners: owners.get(file) ?? [],
  }));
  const unowned = inventory.filter(
    ({ file, owners }) => owners.length === 0 && !baseline.has(file),
  );
  if (unowned.length !== 0)
    throw new Error(
      [
        `${unowned.length} E2E file(s) have no registration reachable from a legacy entry (#1731):`,
        ...unowned.map(({ file }) => `  ${file}`),
      ].join("\n"),
    );
  return inventory;
}

function listTypeScript(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const location = path.join(directory, entry.name);
    if (entry.isDirectory()) return listTypeScript(location);
    return entry.isFile() && entry.name.endsWith(".ts") ? [location] : [];
  });
}
