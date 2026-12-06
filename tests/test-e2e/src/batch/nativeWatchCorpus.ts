import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { isProcessRunning } from "../../../utils/src/isProcessRunning";
import { WatchSession } from "../internal/ttsc/internal/watch";
import { BatchWorkspace } from "./BatchWorkspace";
import type { NativeWatchWorkspace } from "./NativeWatchWorkspace";
import { residentConfigCorpus } from "./residentConfigCorpus";

/**
 * Verifies cold metadata recovery, native JSON membership, warm inputs,
 * duplicate delivery and dead-owner fallback in one public watch session.
 *
 * The selected lint producer is a sibling of the watched TypeScript project.
 * Its initially conflicting Go file must fail before any resident starts;
 * removing only that file must retry through the plugin source subscription.
 * The repaired bytes are the original shared producer, not another fixture.
 *
 * 1. Reject the cold external mixed package, then repair only its Go input and
 *    require the first real resident result without touching
 *    TypeScript/config.
 * 2. Preserve the original thirteen membership, duplicate, source/module and
 *    dead-resident stages, accounting separately for the initial failed cycle.
 * 3. Join the original watch before restoring inputs and running config controls.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual CLI first reports mixed-package setup failure with no resident telemetry, then removing only the conflicting external Go file yields a later real resident result. Existing telemetry distinguishes five JSON/Markdown transitions, duplicate plugin deliveries and forwarded TS7006 after genuine native resident death.
 * @evidence contracts/testing.md#independent-expectations Literal load/update tables distinguish root membership from bytes; source has an untyped parameter and forwarded noImplicitAny requires TS7006 even under strict:false.
 * @evidence contracts/testing.md#distinguishing-cases Cold mixed-package refusal and Go-only repair contrast with subsequent warm operation. Missing/present/deleted JSON, JSON versus Markdown, single versus duplicate plugins and healthy versus dead resident remain separate observations. The Linux candidate additionally checks TypeScript root membership, same-process use recording and native binary replacement.
 * @evidence contracts/testing.md#execution-ownership watchBoundaries invokes this body under watch-resident-inputs on Linux arm64 (via runCandidateBoundaries). Its fixture owns a real CLI watch and successive native residents. Config transitions and fallback require additional native calls.
 * @evidence contracts/e2e.md#necessary-boundary OS events, Go project-input registration, native resident protocol and fallback argv must agree; source-unit counters cannot prove their connection.
 * @evidence contracts/e2e.md#shared-execution Go-only repair supplies the same upfront source/cache to all original stages and the added root and cache transitions. Config and binary changes replace the resident; deliberate death acquires a fallback. All stages borrow the same watcher.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The launcher confirms idle topology before the next edit. The conflict file is initially absent from the prepared producer outside the TypeScript project. After nonce-bound watcher closure, the owner restores source, config, Markdown and module inputs. Failed closure retains the tracked allocation and both errors.
 * @evidence contracts/e2e.md#preserved-coverage Native telemetry retains the five-step JSON/Markdown sequence, duplicate buffer reuse and dead-host compiler flags. Edits to the copied lint rule and its go.mod require replacement residents and the edited diagnostic. Bytes copied under node_modules must stay quiet. watch-compiler-topology separately owns compiler listings, references, outputs and native case. After joined restoration, residentConfigCorpus runs the real/link helper and opt-out controls, while utility/lint-config-transport supplies the shared ScriptGraph requests.
 */
export async function nativeWatchCorpus(
  workspace: NativeWatchWorkspace,
  runningExecutable?: (pid: number) => string,
): Promise<void> {
  const root = path.join(workspace.root, "tools/native-watch");
  const source = path.join(root, "src/main.ts");
  const config = path.join(root, "tsconfig.json");
  const markdown = path.join(root, "docs/spec.md");
  const json = path.join(root, "api/openapi.json");
  const added = path.join(root, "src/added.ts");
  const producer = path.join(workspace.root, "tools/mutable-lint-producer");
  const rule = path.join(producer, "linthost/rules_var.go");
  const module = path.join(producer, "go.mod");
  const conflictingGo = path.join(
    producer,
    "plugin/zz_watch_metadata_failure.go",
  );
  const ignoredPackage = path.join(producer, "node_modules/e2e-watch-pruned");
  assert.equal(fs.existsSync(ignoredPackage), false);
  assert.equal(fs.existsSync(conflictingGo), false);
  assert.ok(
    path.relative(root, producer).startsWith(`..${path.sep}`),
    "the failing Go package must lie outside the watched TypeScript project",
  );
  const originals = new Map(
    [source, config, markdown, rule, module].map((file) => [
      file,
      fs.readFileSync(file),
    ]),
  );
  const lintConfig = path.join(root, "lint.config.cjs");
  assert.equal(fs.existsSync(lintConfig), false);
  fs.writeFileSync(
    lintConfig,
    `module.exports={plugins:{topology:{source:${JSON.stringify(path.join(TestProject.WORKSPACE_ROOT, "packages/lint/test/watch-project-input"))}}},rules:{"topology/project-input":"error","no-var":"warning"}};\n`,
  );
  const mainSource = fs.readFileSync(
    path.join(producer, "plugin/main.go"),
    "utf8",
  );
  const conflictingSource = mainSource.replace(
    /^package main(?=\r?$)/m,
    "package watch_metadata_conflict",
  );
  assert.notEqual(
    conflictingSource,
    mainSource,
    "the authored main package clause must move",
  );
  fs.writeFileSync(conflictingGo, conflictingSource);
  const failures: unknown[] = [];
  const retain =
    "retain" in workspace ? workspace.retain : BatchWorkspace.retain;
  let joined = false;
  let restored = false;
  const session = new WatchSession(root, {
    args: ["--noEmit", "--diagnostics", "--noImplicitAny"],
    env: { TTSC_CACHE_DIR: workspace.cache, TTSC_WATCH_DEBUG_INPUTS: "1" },
    ownershipRoot: workspace.allocatedRoot,
  });
  const samples = (text: string) =>
    [
      ...text.matchAll(
        /@ttsc\/lint resident check: pid=(\d+) programLoads=(\d+) programUpdates=(\d+) reused=(true|false)/g,
      ),
    ].map((match) => ({
      pid: Number(match[1]),
      programLoads: Number(match[2]),
      programUpdates: Number(match[3]),
      reused: match[4] === "true",
    }));
  const sample = (
    index: number,
    pid: number,
    loads: number,
    updates: number,
    reused: boolean,
  ) =>
    assert.deepEqual(
      samples(session.transcript())[index],
      { pid, programLoads: loads, programUpdates: updates, reused },
      session.transcript(),
    );
  const countSamples = (count: number, stage: string): void => {
    const transcript = session.transcript();
    assert.equal(
      samples(transcript).length,
      count,
      `Unexpected resident check count after ${stage}.\n${transcript}`,
    );
  };
  let addedCycles = 0;
  const retired: number[] = [];
  const cycle = async (count: number) => {
    // The original thirteen semantic stages follow one failed metadata cycle.
    await session.waitForBuilds(count + addedCycles + 1);
    await session.waitForIdle();
  };
  try {
    await session.waitForBuilds(1);
    await session.waitForIdle();
    assert.match(
      session.transcript(),
      /Go package selection failed: found packages main .* and watch_metadata_conflict/,
    );
    assert.match(session.transcript(), /\[ttsc\] watch build failed/);
    assert.deepEqual(
      samples(session.transcript()),
      [],
      "cold package refusal must precede resident execution",
    );
    // No TypeScript, descriptor or config mutation may supply this retry.
    const recoveryBoundary = session.transcript().length;
    fs.unlinkSync(conflictingGo);
    await cycle(1);
    assert.ok(
      samples(session.transcript().slice(recoveryBoundary)).length > 0,
      "repairing only the external Go package must start the real resident",
    );
    countSamples(1, "Go package recovery");
    const pid = samples(session.transcript())[0]!.pid;
    assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid);
    sample(0, pid, 1, 0, false);
    fs.mkdirSync(path.dirname(json), { recursive: true });
    fs.writeFileSync(json, '{"name":"created"}\n');
    await cycle(2);
    countSamples(2, "JSON creation");
    sample(1, pid, 2, 0, false);
    fs.writeFileSync(json, '{"name":"edited"}\n');
    await cycle(3);
    countSamples(3, "JSON edit");
    sample(2, pid, 2, 1, true);
    fs.writeFileSync(markdown, "# Revised contract\n");
    await cycle(4);
    countSamples(4, "Markdown edit");
    sample(3, pid, 2, 1, true);
    fs.unlinkSync(json);
    await cycle(5);
    countSamples(5, "JSON removal");
    sample(4, pid, 3, 1, false);
    if (runningExecutable !== undefined) {
      const mutate = async (change: () => void) => {
        const offset = session.transcript().length;
        change();
        addedCycles++;
        await cycle(5);
        return session.transcript().slice(offset);
      };
      const invalid = await mutate(() =>
        fs.writeFileSync(added, 'export const value: number = "broken";\n'),
      );
      assert.match(invalid, /added\.ts[^\n]*TS2322/);
      assert.deepEqual(samples(invalid), [
        { pid, programLoads: 4, programUpdates: 1, reused: false },
      ]);
      const removed = await mutate(() => fs.unlinkSync(added));
      assert.doesNotMatch(removed, /added\.ts[^\n]*TS2322/);
      assert.deepEqual(samples(removed), [
        { pid, programLoads: 5, programUpdates: 1, reused: false },
      ]);

      const binary = runningExecutable(pid);
      const cache = TestProject.physicalPath(
        path.join(workspace.cache, "plugins"),
      );
      const relative = path.relative(cache, binary);
      assert.ok(
        relative !== "" &&
          relative !== ".." &&
          !relative.startsWith(`..${path.sep}`) &&
          !path.isAbsolute(relative),
        binary,
      );
      const stamp = path.join(path.dirname(binary), ".last-used");
      const aged = Date.now() - 40 * 24 * 60 * 60 * 1000;
      fs.writeFileSync(stamp, `${aged}\n`);
      const touched = await mutate(() =>
        fs.writeFileSync(source, "var legacy = 19;\nJSON.stringify(legacy);\n"),
      );
      assert.match(touched, /var legacy = 19/);
      assert.equal(samples(touched).at(-1)?.pid, pid);
      assert.ok(
        Number(fs.readFileSync(stamp, "utf8")) > aged + 24 * 60 * 60 * 1000,
        touched,
      );

      fs.renameSync(binary, `${binary}.removed`);
      assert.equal(fs.existsSync(binary), false, binary);
      const rebuilt = await mutate(() =>
        fs.writeFileSync(source, "var legacy = 20;\nJSON.stringify(legacy);\n"),
      );
      assert.match(rebuilt, /var legacy = 20/);
      assert.ok(fs.statSync(binary).isFile(), binary);
      const replacement = samples(rebuilt).at(-1);
      assert.ok(replacement, rebuilt);
      assert.notEqual(replacement.pid, pid);
      retired.push(pid, replacement.pid);
    }
    const project = JSON.parse(originals.get(config)!.toString());
    project.compilerOptions.plugins = [
      { transform: "@ttsc/lint" },
      { transform: "@ttsc/lint" },
    ];
    fs.writeFileSync(
      source,
      "var legacy = 1;\nJSON.stringify(legacy);\nexport function echo(value: unknown) { return value; }\n",
    );
    await cycle(6);
    const duplicateBoundary = session.transcript().length;
    fs.writeFileSync(config, JSON.stringify(project));
    await cycle(7);
    const duplicate = samples(session.transcript().slice(duplicateBoundary));
    assert.equal(duplicate.length, 2, session.transcript());
    assert.notEqual(duplicate[0]!.pid, pid);
    assert.deepEqual(
      duplicate.map(({ pid: _, ...value }) => value),
      [
        { programLoads: 1, programUpdates: 0, reused: false },
        { programLoads: 1, programUpdates: 0, reused: true },
      ],
    );
    assert.equal(duplicate[1]!.pid, duplicate[0]!.pid);
    const updateBoundary = session.transcript().length;
    fs.appendFileSync(source, "// refreshed duplicate delivery\n");
    await cycle(8);
    assert.deepEqual(samples(session.transcript().slice(updateBoundary)), [
      {
        pid: duplicate[0]!.pid,
        programLoads: 1,
        programUpdates: 1,
        reused: true,
      },
      {
        pid: duplicate[0]!.pid,
        programLoads: 1,
        programUpdates: 2,
        reused: true,
      },
    ]);
    assert.doesNotMatch(session.transcript(), /invalid request/i);
    project.compilerOptions.plugins = [{ transform: "@ttsc/lint" }];
    const singleBoundary = session.transcript().length;
    fs.writeFileSync(config, JSON.stringify(project));
    await cycle(9);
    const single = samples(session.transcript().slice(singleBoundary));
    assert.equal(single.length, 1, session.transcript());
    assert.notEqual(single[0]!.pid, duplicate[0]!.pid);
    const ruleText = originals.get(rule)!.toString();
    const editedRule = ruleText.replace(
      '"Unexpected var, use let or const instead."',
      '"Unexpected var, from the watched sibling Go source."',
    );
    assert.notEqual(editedRule, ruleText);
    const sourceBoundary = session.transcript().length;
    fs.writeFileSync(rule, editedRule);
    await cycle(10);
    assert.match(
      session.transcript().slice(sourceBoundary),
      /Unexpected var, from the watched sibling Go source\./,
    );
    const sourceEpoch = samples(session.transcript().slice(sourceBoundary));
    assert.equal(sourceEpoch.length, 1);
    assert.notEqual(sourceEpoch[0]!.pid, single[0]!.pid);
    const moduleBoundary = session.transcript().length;
    fs.appendFileSync(module, "\n// watched owning module metadata\n");
    await cycle(11);
    assert.match(
      session.transcript().slice(moduleBoundary),
      /Unexpected var, from the watched sibling Go source\./,
    );
    const moduleEpoch = samples(session.transcript().slice(moduleBoundary));
    assert.equal(moduleEpoch.length, 1);
    assert.notEqual(moduleEpoch[0]!.pid, sourceEpoch[0]!.pid);
    const ignoredBoundary = session.transcript().length;
    fs.mkdirSync(ignoredPackage);
    fs.copyFileSync(rule, path.join(ignoredPackage, "ignored.go"));
    await session.waitForQuiet(3_000);
    assert.deepEqual(samples(session.transcript().slice(ignoredBoundary)), []);
    fs.writeFileSync(
      source,
      "var legacy = 1;\nJSON.stringify(legacy);\nexport function echo(value) { return value; }\n",
    );
    await cycle(12);
    const healthy = session.transcript();
    const healthyCount = (healthy.match(/TS7006/g) ?? []).length;
    assert.ok(healthyCount >= 1, healthy);
    assert.ok(
      Number.isSafeInteger(moduleEpoch[0]!.pid) &&
        moduleEpoch[0]!.pid > 0 &&
        moduleEpoch[0]!.pid !== process.pid,
    );
    process.kill(moduleEpoch[0]!.pid);
    fs.appendFileSync(source, "// changed after actual resident death\n");
    await cycle(13);
    assert.equal(
      (session.transcript().match(/TS7006/g) ?? []).length,
      healthyCount + 1,
      session.transcript(),
    );
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      await session.close();
      joined = true;
      // A retired resident is a grandchild; once closure ends it, a zombie
      // awaiting collection still answers signal zero.
      for (const pid of retired)
        assert.equal(
          isProcessRunning(pid),
          false,
          `resident ${pid} still runs`,
        );
    } catch (error) {
      retain("native watch did not acknowledge actual native-owner closure");
      failures.push(error);
    }
    const restorationStart = failures.length;
    if (joined)
      for (const restore of [
        ...[...originals].map(
          ([file, bytes]) =>
            () =>
              fs.writeFileSync(file, bytes),
        ),
        () => {
          if (fs.existsSync(json)) fs.unlinkSync(json);
        },
        () => {
          if (fs.existsSync(added)) fs.unlinkSync(added);
        },
        () => fs.unlinkSync(lintConfig),
        () => {
          if (fs.existsSync(conflictingGo)) fs.unlinkSync(conflictingGo);
        },
        () => {
          if (fs.existsSync(ignoredPackage))
            fs.rmSync(ignoredPackage, { recursive: true });
        },
      ])
        try {
          restore();
        } catch (error) {
          retain(
            "native watch authored input restoration failed after closure",
          );
          failures.push(error);
        }
    restored = joined && failures.length === restorationStart;
  }
  if (restored) {
    try {
      await residentConfigCorpus(workspace);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(failures, "native shared watch and shutdown");
}
