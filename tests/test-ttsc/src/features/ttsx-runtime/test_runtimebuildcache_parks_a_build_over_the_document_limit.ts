import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies a build over the document limit is refused before its outputs are
 * read and is still parked, so later runs adopt it without compiling.
 *
 * A publication read every output and then refused a build over 128 MiB, and a
 * refused publication parked nothing, so a program that ran long enough lost
 * its build and every later run compiled the project again (samchon/ttsc#2153).
 * Parking has no size limit.
 *
 * 1. Build under a small injected limit, step the deferred publication to its end
 *    as a long program does, and park at program end: require one producer, a
 *    size refusal after zero output reads, the admission lock released before
 *    the program ends, and a parked build.
 * 2. Run twice more as long programs and once as a short one: require each to
 *    adopt the parked build without a producer.
 * 3. Move the input: require one producer for the new state.
 * 4. In a system store, build as the launcher and as a deferring host: require
 *    each oversized build to be parked and the next run of each to adopt it
 *    without a producer.
 *
 * @evidence contracts/testing.md#behavioral-verification The production RuntimeBuildCache.run builds, publishes, parks and adopts real output files; producers are counted in the producer and reads in the store's decisions.
 * @evidence contracts/testing.md#independent-expectations The output is larger than the authored limit, so the refusal and its reason follow from the sizes; the served text is the producer's own.
 * @evidence contracts/testing.md#distinguishing-cases Long and short programs, a fresh build and an adopted one, an unchanged and a moved input, and a caller-owned and a system store, whose publication takes a separate path.
 * @evidence contracts/testing.md#execution-ownership Owns one temporary root and removes it; the producer is in-process, so no process starts.
 */
export async function test_runtimebuildcache_parks_a_build_over_the_document_limit(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-cache-oversized-")),
  );
  try {
    const directory = path.join(root, "cache");
    let disk = 1;
    let builds = 0;
    let sequence = 0;
    const decisions: {
      outcome: string;
      reason?: string;
      outputReads: number;
      documentReads: number;
    }[] = [];
    const request = async (program: "long" | "short"): Promise<string> => {
      let publication: RuntimeBuildCache.Publication | undefined;
      const emitDir = path.join(root, `run-${++sequence}`, "emit");
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      const result = RuntimeBuildCache.run({
        directory,
        emitDir,
        maxBytes: 64,
        onDecision: (decision) => decisions.push(decision),
        capture: () => undefined,
        admit: () => true,
        identity: () => "build",
        replay: (stored) =>
          Object.keys(stored.compilerObservations ?? {})[0] === `state-${disk}`
            ? undefined
            : `state-${disk}`,
        record: (fresh) => ({
          ...fresh,
          compilerObservations: { [`state-${disk}`]: {} },
        }),
        parked: () => ({ state: disk }),
        recordParked: (fresh, state) => ({
          ...fresh,
          compilerObservations: {
            [`state-${(state as { state: number }).state}`]: {},
          },
        }),
        defer: (deferred) => {
          publication = deferred;
        },
        build: (): TtscBuildResult => {
          builds++;
          fs.writeFileSync(
            output,
            `// state ${disk}\n${"exports.value = 1;\n".repeat(16)}`,
          );
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            emittedSources: { [output]: [path.join(root, "main.ts")] },
          };
        },
      });
      const served = Object.keys(result.emittedSources ?? {})[0]!;
      const text = fs.readFileSync(served, "utf8").split("\n")[0]!;
      if (program === "long")
        for (;;) {
          const progress = publication!.step();
          if (progress === true) break;
          if (progress !== false) await progress;
        }
      if (program === "long")
        assert.ok(
          !fs
            .readdirSync(directory)
            .some(
              (name) =>
                name.endsWith(".lock") &&
                fs.existsSync(path.join(directory, name, "current")),
            ),
          "a run waiting for the request builds before the program ends",
        );
      publication?.park();
      return text;
    };

    assert.equal(await request("long"), "// state 1");
    assert.equal(builds, 1);
    assert.deepEqual(
      decisions.filter((decision) => decision.reason === "output-byte-limit"),
      [
        {
          outcome: "not-recorded",
          reason: "output-byte-limit",
          outputReads: 0,
          documentReads: 0,
        },
      ],
      "the size refusal reads no output",
    );
    assert.ok(
      fs.readdirSync(directory).some((name) => name.endsWith(".pending")),
      "the refused build is parked",
    );

    for (const program of ["long", "long", "short"] as const)
      assert.equal(await request(program), "// state 1");
    assert.equal(builds, 1, "every later run adopts the parked build");

    disk = 2;
    assert.equal(await request("long"), "// state 2");
    assert.equal(builds, 2, "a moved input builds once");

    const systemCache = path.join(root, "runtime");
    const project = path.join(root, "consumer");
    fs.mkdirSync(project);
    const canChange = (directory: string) =>
      systemRuntimeRunCanChange(directory, systemCache, [project]);
    const system = (mode: "launcher" | "host"): boolean => {
      const run = path.join(systemCache, "project", `${mode}-${++sequence}`);
      const emitDir = path.join(
        run,
        "deps",
        "a".repeat(16),
        "gen-" + crypto.randomBytes(16).toString("hex"),
      );
      fs.mkdirSync(emitDir, { recursive: true });
      let publication: RuntimeBuildCache.Publication | undefined;
      let built = false;
      RuntimeBuildCache.run({
        directory: path.join(systemCache, "runtime-builds"),
        canChange,
        runDir: run,
        parkIn: mode === "launcher" ? run : undefined,
        defer:
          mode === "host"
            ? (deferred) => {
                publication = deferred;
              }
            : undefined,
        emitDir,
        maxBytes: 64,
        capture: () => undefined,
        admit: () => true,
        identity: () => `system-${mode}`,
        replay: () => undefined,
        recordParked: (fresh) => fresh,
        build: (): TtscBuildResult => {
          built = true;
          const output = path.join(emitDir, "main.js");
          fs.writeFileSync(output, "exports.value = 1;\n".repeat(16));
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            compilerObservations: {},
            emittedSources: { [output]: [path.join(project, "main.ts")] },
          };
        },
      });
      publication?.park();
      RuntimeBuildCache.parkRequested(
        run,
        path.join(systemCache, "runtime-builds"),
        canChange,
      );
      return built;
    };
    for (const mode of ["launcher", "host"] as const) {
      assert.equal(system(mode), true, `${mode}: the first run builds`);
      assert.equal(
        system(mode),
        false,
        `${mode}: the next run adopts the parked build`,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
