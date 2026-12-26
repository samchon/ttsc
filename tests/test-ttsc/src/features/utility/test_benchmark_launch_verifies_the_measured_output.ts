import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkPerformanceRelease as Release } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceRelease.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies each measured command produces its launch result (#3244).
 *
 * 1. Run the plain and strip turns with authored process results.
 * 2. Return stale JavaScript, the wrong transform or a missing runtime result.
 * 3. Check sample admission and source restoration after each failure.
 *
 * @evidence contracts/testing.md#behavioral-verification The production turn edits a temporary source and records samples from a supplied runner.
 * @evidence contracts/testing.md#independent-expectations Three commands in three states each contribute time and a 20 MiB peak split between launcher and child. Only the edited plain emit keeps the console call.
 * @evidence contracts/testing.md#distinguishing-cases Zero exit status cannot distinguish a stale emit, retained or lost call, or malformed runtime output. The entry proves execution only.
 * @evidence contracts/testing.md#execution-ownership The runner supplies all outputs in the unit's own directory without installing packages or starting processes.
 */
export async function test_benchmark_launch_verifies_the_measured_output(): Promise<void> {
  const root = TestProject.tmpdir("benchmark-launch-");
  try {
    const source = path.join(root, "src/internal/serializeCompilerError.ts");
    const output = path.join(root, "lib/internal/serializeCompilerError.js");
    const original = "export function serializeCompilerError() {}\n";
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(source, original);
    const turn = async (
      kind: "plain" | "strip",
      fault?:
        | "stale"
        | "call"
        | "empty"
        | "late"
        | "runtime"
        | "missing"
        | "duplicate",
    ) => {
      let calls = 0;
      let samples = 0;
      const breakdown = { total: 20, phase: "", launcher: 4, descendants: 16 };
      try {
        await Release.launchTurn(
          {
            empty: () => {
              if (fs.existsSync(output)) fs.unlinkSync(output);
            },
            project: () => root,
            file: (_, __, name) => name,
            run: async (_, __, args) => {
              ++calls;
              const edited = fs.readFileSync(source, "utf8") !== original;
              assert.equal(edited, calls % 3 === 0);
              let stdout = "";
              if (args[0] === "lib/launcher/ttsx.js") {
                stdout = "RESULT {}\r\n";
                if (fault === "missing") stdout = "";
                if (fault === "runtime") stdout = "RESULT {} trailing\n";
                if (fault === "duplicate") stdout += stdout;
              } else if (!args.includes("--noEmit")) {
                let text = fault === "empty" ? "" : original;
                if ((edited && fault !== "stale") || fault === "late") {
                  text += 'export const probe1 = "probe-1-end";\n';
                  if ((kind === "plain") !== (fault === "call"))
                    text += 'console.log("strip-me-1");\n';
                }
                fs.writeFileSync(output, text);
              }
              return { wall: 10, peak: 20, stdout, breakdown };
            },
          },
          "candidate",
          kind,
          (_, unit, value, __, detail) => {
            ++samples;
            assert.equal(value, unit === "ms" ? 10 : 20);
            if (!fault)
              assert.equal(detail, unit === "MiB" ? breakdown : undefined);
          },
          true,
        );
        assert.equal(calls, 9);
        assert.equal(samples, 18);
      } catch (error) {
        assert.equal(samples, 2 * (calls - 1));
        throw error;
      } finally {
        assert.equal(fs.readFileSync(source, "utf8"), original);
      }
    };
    await assert.rejects(
      turn("strip", "stale"),
      /Unexpected emit/,
      "accepted stale JavaScript",
    );
    for (const kind of ["plain", "strip"] as const) {
      await turn(kind);
      for (const fault of ["call", "empty", "late"] as const)
        await assert.rejects(turn(kind, fault), /Unexpected emit/);
      for (const fault of ["runtime", "missing", "duplicate"] as const)
        await assert.rejects(turn(kind, fault), /Unexpected runtime result/);
    }
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}
