import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";

import { loadBenchmarkInstallation } from "../../internal/loadBenchmarkInstallation";

/**
 * Verifies the watch setup measures one cold lint preparation (#3012).
 *
 * 1. Seed the two installations with Go objects and plugin binaries.
 * 2. Supply a launcher with a metadata call and two timed build calls.
 * 3. Check isolation and reject a missing plugin or incomplete trace.
 * 4. Prepare both versions together and check that neither requests a trace.
 *
 * @evidence contracts/testing.md#behavioral-verification The installation prepares lint with a supplied launcher that sees the selected command and cache state at launch.
 * @evidence contracts/testing.md#independent-expectations The fixture spans 40 and 78 ms across two builds. A preceding metadata call must contribute neither duration. Only the selected installation starts cold.
 * @evidence contracts/testing.md#distinguishing-cases A zero exit without a plugin, a missing build and an unmatched attempt cannot certify a cold sample. Paired runs keep their original setup.
 * @evidence contracts/testing.md#execution-ownership The unit supplies local streams and trace records in the worker's temporary folder. It starts no process and measures no real build.
 */
export async function test_benchmark_release_prepares_cold_lint(): Promise<void> {
  const load = loadBenchmarkInstallation();
  for (const variant of ["release", "candidate"] as const) {
    const other = variant === "release" ? "candidate" : "release";
    for (const mode of ["valid", "missing", "empty", "partial"] as const) {
      const logs: string[] = [];
      let calls = 0;
      const installation = load({
        variants: [variant],
        spawn: (_, args, { env, cwd }) => {
          ++calls;
          assert.ok(
            files(variant).every((file) => !fs.existsSync(file)),
            "lint preparation reused a prior cache",
          );
          assert.ok(files(other).every((file) => fs.existsSync(file)));
          assert.equal(cwd, path.join(installation.root, variant, "lint"));
          assert.deepEqual(args, [
            path.join(
              installation.root,
              variant,
              "node_modules/ttsc/lib/launcher/ttsc.js",
            ),
            "prepare",
            "-p",
            "tsconfig.json",
          ]);
          assert.equal(env.GOCACHE, path.dirname(files(variant)[0]!));
          const trace = env.TTSC_E2E_TRACE!;
          assert.deepEqual(fs.readdirSync(trace), []);
          const events: string[] = [];
          for (const [id, command, ms] of [
            ["1", "list", 17],
            ["2", "build", 40],
            ["3", "build", 78],
          ] as const) {
            if (mode === "empty" && command === "build") continue;
            const common = {
              schema: 1,
              argv: ["/bin/go", command],
              invocation: id,
              startLowerBound: new Date(1_000).toISOString(),
            };
            events.push(
              JSON.stringify({ ...common, event: "process-attempt" }),
            );
            if (mode === "partial" && id === "3") continue;
            events.push(
              JSON.stringify({
                ...common,
                event: "process-result",
                startUpperBound: new Date(1_000 + ms).toISOString(),
                data: { started: true, status: 0 },
              }),
            );
          }
          fs.writeFileSync(path.join(trace, "go.jsonl"), events.join("\n"));
          const child = Object.assign(new EventEmitter(), {
            stdout: new PassThrough(),
          });
          queueMicrotask(() => {
            if (mode !== "missing") child.stdout.write("ttsc: prepared lint\n");
            child.emit("close", 0);
          });
          return child;
        },
      });
      const files = (name: string) => [
        path.join(installation.root, `state-${name}`, "go/object"),
        path.join(installation.root, `state-${name}`, "tmp/prior"),
        path.join(
          installation.root,
          name,
          "lint/node_modules/.cache/ttsc/plugins/binary",
        ),
      ];
      for (const file of [...files(variant), ...files(other)]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "cached");
      }
      const run = installation.prepare("lint", (line) => logs.push(line));
      if (mode === "valid") {
        await run;
        assert.equal(logs.length, 1);
        assert.match(logs[0]!, /traced go build calls \(ms\) \[40,78\]/);
      } else {
        await assert.rejects(run, {
          message: {
            missing: `${variant} prepared no lint plugin`,
            empty: "No cold lint build observed",
            partial: "Incomplete lint preparation trace",
          }[mode],
        });
        assert.deepEqual(logs, []);
      }
      assert.equal(calls, 1);
      assert.equal(installation.environment(variant).TTSC_E2E_TRACE, undefined);
      installation.dispose();
    }
  }
  const logs: string[] = [];
  const paired = load({
    variants: ["release", "candidate"],
    spawn: (_, __, { env }) => {
      assert.equal(env.TTSC_E2E_TRACE, undefined);
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("close", 0));
      return child;
    },
  });
  await paired.prepare("lint", (line) => logs.push(line));
  assert.equal(logs.length, 2);
  assert.match(logs[0]!, /^release lint preparation /);
  assert.match(logs[1]!, /^candidate lint preparation /);
}
