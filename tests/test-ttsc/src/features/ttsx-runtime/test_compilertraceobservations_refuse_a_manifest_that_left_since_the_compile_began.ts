import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a `package.json` that left since the compile began is not recorded
 * as one the compile never found.
 *
 * The compiler reads the nearest manifest of each file without a trace line,
 * and the runtime hashes the inputs while the program runs. A program that
 * deletes such a manifest left the build recorded as if it had been absent, so
 * the next run reused an output of the wrong module format.
 *
 * 1. Write a project whose sources lie below a manifest of their own, with an
 *    installed type package.
 * 2. Delete the manifest after the compile and during it. Delete one the compiler
 *    named in a trace that no clock orders, and the one of the type package.
 * 3. Delete nothing, and add an entry above the project during the compile: both
 *    are recorded, with the manifest and with the absence of one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder reads an authored report over real files, each moved at a real instant between its three questions.
 * @evidence contracts/testing.md#independent-expectations TypeScript takes a file's module format from the nearest manifest, so a build with one can never stand for a tree without it.
 * @evidence contracts/testing.md#distinguishing-cases Each deletion is refused by its own rule, beside an untouched project and a foreign entry that must stay recordable.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary project, removes it, and starts no process.
 */
export function test_compilertraceobservations_refuse_a_manifest_that_left_since_the_compile_began(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-manifest-left-"));
  try {
    const at = (...names: string[]): string =>
      path.join(root, "outer", "app", ...names);
    const config = at("tsconfig.json");
    const source = at("lib", "main.ts");
    const manifest = at("lib", "package.json");
    const typed = at("node_modules", "@types", "foo", "package.json");
    const texts = {
      [config]: JSON.stringify({
        // Only the local type root is a listing input. A changed ancestor
        // can invalidate a missing implicit type root independently (#3386).
        compilerOptions: { types: ["*"], typeRoots: ["./node_modules/@types"] },
        files: ["lib/main.ts"],
      }),
      [source]: "export const main = 1;\n",
      [manifest]: '{ "type": "module" }',
      [typed]: '{ "name": "@types/foo" }',
    };
    for (const [file, text] of Object.entries(texts)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    const above = path.join(root, "outer", "package.json");
    const device = fs.statSync(root, { bigint: true }).dev;

    const moments: Record<
      string,
      {
        compiling?: () => void;
        started?: () => void;
        /** A line the compiler prints beside the file it lists. */
        line?: string;
        /** Whether no clock orders the reading, as for a trace taken first. */
        unordered?: boolean;
        outcome: "recorded" | "unsettled" | "unrecorded";
      }
    > = {
      "nothing left": { outcome: "recorded" },
      "an entry above the project": {
        compiling: () =>
          fs.writeFileSync(path.join(root, "outer", "other.log"), ""),
        outcome: "recorded",
      },
      "a manifest the program deletes": {
        started: () => fs.rmSync(manifest),
        outcome: "unsettled",
      },
      "a manifest deleted during the compile": {
        compiling: () => fs.rmSync(manifest),
        outcome: "unsettled",
      },
      "a manifest the compiler named": {
        compiling: () => fs.rmSync(at("lib", "named", "package.json")),
        line: `Found 'package.json' at '${at("lib", "named", "package.json")}'.`,
        unordered: true,
        outcome: "unrecorded",
      },
      "a type package's manifest": {
        started: () => fs.rmSync(typed),
        outcome: "unsettled",
      },
    };
    const failures: Error[] = [];
    for (const [moment, row] of Object.entries(moments))
      try {
        for (const [file, text] of Object.entries(texts))
          if (!fs.existsSync(file)) fs.writeFileSync(file, text);
        fs.mkdirSync(at("lib", "named"), { recursive: true });
        fs.writeFileSync(at("lib", "named", "package.json"), "{}");

        const stamped = new Map([[device, nextFilesystemTick()]]);
        const absent = CompilerTraceObservations.absentManifests([config]);
        row.compiling?.();
        const output = `${row.line ?? ""}\n${source}\n`;
        const inPlace = CompilerTraceObservations.foldersInPlace(
          output,
          [config],
          stamped,
          absent,
        );
        row.started?.();
        const observe = () =>
          CompilerTraceObservations.observe({
            output,
            configPaths: [config],
            configInputs: [],
            compilerArgs: [],
            contents: RuntimeInputContents.open(
              config,
              undefined,
              undefined,
              row.unordered === true ? false : stamped,
              undefined,
              row.unordered === true ? undefined : inPlace,
            ),
          });
        if (row.outcome === "unsettled")
          assert.throws(observe, RuntimeInputContents.UnsettledInput);
        else {
          const observations = observe();
          assert.equal(
            observations === undefined ? "unrecorded" : "recorded",
            row.outcome,
          );
          if (observations !== undefined) {
            assert.equal(observations[manifest]?.readFile?.ok, true);
            assert.equal(observations[typed]?.readFile?.ok, true);
            assert.equal(observations[above]?.fileExists, false);
          }
        }
      } catch (cause) {
        failures.push(new Error(moment, { cause }));
      }
    if (failures.length !== 0)
      throw new AggregateError(failures, "manifests judged after a compile");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
