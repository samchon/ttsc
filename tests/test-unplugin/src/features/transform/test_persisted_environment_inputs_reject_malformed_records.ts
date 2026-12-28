import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { environmentDigest } from "../../../../utils/src/internal/environmentDigest";

/**
 * Verifies a stored environment read counts only in its whole and present form,
 * a digest per name. A malformed field cannot mean that the generation read no
 * environment, and an older format holds plain values (samchon/ttsc#3916).
 *
 * 1. Publish a valid result, then edit its owned JSON at the persistence boundary.
 * 2. Require malformed publications to yield compile ownership and malformed
 *    project records to be rejected, collecting every case's verdict.
 * 3. Preserve valid omission, absence, empty values and literal dictionary names,
 *    and require an adopter to get the values. Changed valid reads must still
 *    decline shared adoption.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual shared-store publication/claim and project-record readers on owned JSON files. Invalid whole fields, names and values must not be adopted or returned; valid records retain matching adoption and mismatching compile ownership.
 * @evidence contracts/testing.md#independent-expectations Authored JSON shapes and literal environment values define record validity and read equality independently of either reader or its validation helper. `environmentDigest` spells the stored form without product code.
 * @evidence contracts/testing.md#distinguishing-cases Covers omitted and empty records, null absence, present-empty and changed values, prototype-like literal names, null/array/string/number/boolean whole fields, empty names and invalid entry values. The two rows of the older format would hold in the claimed environment, so only their form refuses them. Both persistence readers see the same matrix, and errors are collected across all cases.
 * @evidence contracts/testing.md#execution-ownership A source unit owns temporary store/record files and real compile claims, releasing every claim in finally. It changes only its own serialized test data and replaces no filesystem method, global environment, compiler, worker or installed consumer.
 */
export async function test_persisted_environment_inputs_reject_malformed_records(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-persisted-environment-record-");
  const identity = "a".repeat(32);
  const state = "b".repeat(32);
  const ledger = new TestFailureLedger();
  const production = environmentDigest("production");
  const cases: {
    name: string;
    /** The reads of a valid field, which is stored in the present form. */
    reads?: Record<string, string | null>;
    /** A field that is stored as it stands and has to be refused. */
    stored?: unknown;
    environment?: NodeJS.ProcessEnv;
    adopt?: boolean;
  }[] = [
    { name: "omitted", adopt: true },
    { name: "empty", reads: {}, adopt: true },
    { name: "unset", reads: { MODE: null }, adopt: true },
    {
      name: "empty-value",
      reads: { MODE: "" },
      environment: { MODE: "" },
      adopt: true,
    },
    {
      name: "matching",
      reads: { MODE: "production" },
      environment: { MODE: "production" },
      adopt: true,
    },
    {
      name: "changed",
      reads: { MODE: "production" },
      environment: { MODE: "development" },
    },
    {
      name: "unset-became-empty",
      reads: { MODE: null },
      environment: { MODE: "" },
    },
    { name: "empty-became-unset", reads: { MODE: "" } },
    {
      name: "literal-names",
      reads: Object.fromEntries([
        ["__proto__", "literal"],
        ["constructor", null],
      ]),
      environment: Object.fromEntries([["__proto__", "literal"]]),
      adopt: true,
    },
    {
      name: "older-value",
      stored: { MODE: "production" },
      environment: { MODE: "production" },
    },
    { name: "older-unset", stored: { MODE: null } },
    { name: "null", stored: null },
    { name: "empty-array", stored: [] },
    { name: "array", stored: ["MODE"] },
    { name: "empty-string", stored: "" },
    { name: "number", stored: 42 },
    { name: "boolean", stored: false },
    { name: "empty-name", stored: { "": environmentDigest(null) } },
    { name: "number-value", stored: { MODE: 42 } },
    { name: "object-value", stored: { MODE: {} } },
    {
      name: "half-a-digest",
      stored: { MODE: production.slice(1) },
      environment: { MODE: "production" },
    },
    {
      name: "mixed-invalid",
      stored: { MODE: production, BROKEN: [] },
      environment: { MODE: "production" },
    },
  ];
  for (const test of cases) {
    const directory = path.join(root, test.name);
    fs.mkdirSync(directory);
    const invalid = Object.hasOwn(test, "stored");
    const stored = invalid
      ? test.stored
      : test.reads &&
        Object.fromEntries(
          Object.entries(test.reads).map(([name, value]) => [
            name,
            environmentDigest(value),
          ]),
        );
    const fields = stored === undefined ? {} : { environmentInputs: stored };
    const recordFile = path.join(directory, "record.json");
    fs.writeFileSync(
      recordFile,
      JSON.stringify({
        ...fields,
        inputs: {},
        membership: null,
        root: directory,
        signal: 0,
        tsconfig: path.join(directory, "tsconfig.json"),
      }),
    );
    ledger.row(`${test.name}: project record`, () =>
      assert.equal(
        readProjectRecordFile(recordFile) !== undefined,
        !invalid,
      ),
    );
    const publication: TtscSharedCompilePublication = {
      externalInputHashes: {},
      externalInputRealpaths: {},
      result: {
        type: "success",
        typescript: { "main.ts": "export const value = 1;\n" },
      },
      scratchDirectory: directory,
    };
    const owner = await claimSharedCompile(directory, identity, state, {
      adopt: false,
    });
    assert.ok(owner?.kind === "compile");
    try {
      await owner.publish(publication);
    } finally {
      owner.release();
    }
    // The published manifest keeps its content keys; only the authored
    // fields change.
    const manifestFile = path.join(directory, `${identity}-${state}.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    fs.writeFileSync(
      manifestFile,
      JSON.stringify({
        ...manifest,
        result: { ...manifest.result, ...fields },
      }),
    );
    const claim = await claimSharedCompile(directory, identity, state, {
      adopt: true,
      environment: test.environment ?? {},
    });
    try {
      assert.equal(claim?.kind, test.adopt ? "adopt" : "compile");
      if (claim?.kind === "adopt") {
        assert.ok(claim.publication.result.type === "success");
        assert.deepEqual(
          claim.publication.result.environmentInputs,
          test.reads,
        );
      }
    } catch (error) {
      ledger.add(
        new Error(`${test.name}: shared publication`, { cause: error }),
      );
    } finally {
      if (claim?.kind === "compile") claim.release();
    }
  }
  ledger.throwIfFailed("Persisted environment record cases failed");
}
