import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { disposeCachedTransform } from "../../../../../packages/unplugin/src/core/transform/cache/disposeCachedTransform";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { disposeFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/disposeFilesystemClockReference";
import { refreshFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/refreshFilesystemClockReference";
import { releaseCaptureResources } from "../../../../../packages/unplugin/src/core/transform/generation/releaseCaptureResources";
import { removeCaptureScratch } from "../../../../../packages/unplugin/src/core/transform/generation/removeCaptureScratch";
import {
  generationNotificationsAvailable,
  retainGenerationNotifications,
} from "../../../../../packages/unplugin/src/core/transform/generation/retainGenerationNotifications";
import { transferCaptureClockReference } from "../../../../../packages/unplugin/src/core/transform/generation/transferCaptureClockReference";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { captureUnitGenerationInputs } from "../../internal/transform-project-cache/captureUnitGenerationInputs";

/**
 * Verifies a delivery reads no input whose metadata still proves its content,
 * reads a touched one again once, and compiles for a changed one that it
 * reaches.
 *
 * A project has far more inputs than modules. A delivery that reads them all
 * costs their product, and one that trusts a stale proof delivers old output.
 *
 * 1. Keep a generation over twelve modules, 48 declarations and 100 descriptors.
 * 2. Deliver every module twice, and count the reads of the second round.
 * 3. Touch inputs without a change, and count the reads of two modules.
 * 4. Change an input, and ask for a module again.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc, both captures, both trackers, the release of a compile and the choice of the cache run over real files with a counting filesystem.
 * @evidence contracts/testing.md#independent-expectations The test wrote the files and the graph, so it knows what each module reaches. Node's SHA-256 and realpath give the facts of the answer. An unchanged file needs no read and a touched one needs one for each of its names.
 * @evidence contracts/testing.md#distinguishing-cases Shared against partitioned inputs, working against refused watches, a graph against an answer that calls its empty dependencies complete, and touched against changed inputs that a module reaches or does not reach.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler or native watch runs, so a changed input ends at the choice of a new compile.
 */
export async function test_persistent_validation_reuses_only_qualified_input_witnesses(): Promise<void> {
  const source = "export const value = 1;\n";
  const output = "export const compiled = 2;\n";
  const list = (length: number, name: (index: number) => string): string[] =>
    Array.from({ length }, (_, index) => name(index));
  const moduleNames = list(12, (index) => `src/mod${index}.ts`);
  const externalNames = list(24, (i) => `node_modules/dep${i}/index.d.ts`);
  const globalNames = list(24, (i) => `node_modules/global${i}/index.d.ts`);
  const descriptorNames = list(
    100,
    (index) => `node_modules/descriptor/input-${index}.json`,
  );
  const files: Record<string, string> = {
    "package.json": '{"name":"validation-corpus"}',
    "tsconfig.json": '{"include":["src"]}',
    ...Object.fromEntries(moduleNames.map((name) => [name, source])),
    ...Object.fromEntries(
      [...externalNames, ...globalNames].map((name, index) => [
        name,
        `export declare const input${index}: number;\n`,
      ]),
    ),
    // Every second descriptor is absent.
    ...Object.fromEntries(
      descriptorNames
        .filter((_, index) => index % 2 === 0)
        .map((name) => [name, "{}\n"]),
    ),
  };
  const root = TestProject.physicalPath(TestProject.createProject(files));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const alias = "global-alias/index.d.ts";
  fs.symlinkSync(
    at("node_modules/global0"),
    at("global-alias"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.equal(
    fs.realpathSync.native(at(alias)),
    fs.realpathSync.native(at(globalNames[0]!)),
  );
  const config = at("tsconfig.json");
  const options = resolveOptions({ project: config });
  const key = createTransformCacheKey({
    aliasPaths: {},
    compilerOptions: options.compilerOptions,
    plugins: options.plugins,
    tsconfig: config,
  });
  const digest = (file: string): string =>
    createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const touch = (name: string): void =>
    fs.utimesSync(at(name), new Date(1000), new Date(1000));

  /** Keep a generation of the described graph, and judge its deliveries. */
  const judge = async (
    props: {
      /** The answer calls its missing dependencies complete. */
      complete?: boolean;
      globals?: string[];
      names: string[];
      reaches: (index: number) => string[];
      /** The system refuses every watch. */
      refused?: boolean;
    },
    body: (generation: {
      action: (file: string) => string;
      append: (name: string) => void;
      counts: { metadata: number; reads: number; stats: number };
      deliver: (file: string) => Promise<void>;
      kept: () => boolean;
      modules: string[];
      reset: () => void;
    }) => Promise<void>,
  ): Promise<void> => {
    for (const name of Object.keys(files))
      fs.utimesSync(at(name), new Date(0), new Date(0));
    nextFilesystemTick();
    const counts = { metadata: 0, reads: 0, stats: 0 };
    const reset = (): void =>
      void Object.assign(counts, { metadata: 0, reads: 0, stats: 0 });
    const cache = createTtscTransformCache({
      caseSensitive: () => true,
      lstat: (file) => {
        if (file.startsWith(root + path.sep)) counts.metadata++;
        return fs.lstatSync(file, { bigint: true });
      },
      readFile: (file) => {
        counts.reads++;
        return fs.readFileSync(file);
      },
      stat: (file) => {
        counts.stats++;
        return fs.statSync(file);
      },
      watch: () => {
        if (props.refused === true)
          throw Object.assign(new Error("no watch is left"), {
            code: "ENOSPC",
          });
        return { close: () => undefined };
      },
    });
    const filesystem = transformFilesystem(cache);
    const modules = props.names.map(at);
    const edges = props.names.map((_, index) => props.reaches(index));
    const globals = props.globals ?? [];
    const proven = [...new Set([...props.names, ...edges.flat(), ...globals])];
    const hostInputs = [config, ...descriptorNames.map(at)];
    const result: ITtscCompilerTransformation.ISuccess = {
      type: "success",
      typescript: Object.fromEntries(props.names.map((name) => [name, output])),
      graph: {
        edges: Object.fromEntries(
          props.names.map((name, index) => [name, edges[index]!]),
        ),
        globals,
        configs: [],
        inputHashes: Object.fromEntries(
          proven.map((name) => [name, digest(at(name))]),
        ),
        inputRealpaths: Object.fromEntries(
          proven.map((name) => [name, fs.realpathSync.native(at(name))]),
        ),
      },
      hostInputs,
      hostInputHashes: Object.fromEntries(
        hostInputs.map((file) => [
          file,
          fs.existsSync(file) ? digest(file) : null,
        ]),
      ),
      hostInputRealpaths: Object.fromEntries(
        hostInputs.map((file) => [
          file,
          fs.existsSync(file) ? fs.realpathSync.native(file) : null,
        ]),
      ),
      ...(props.complete === true ? { dependenciesComplete: props.names } : {}),
    };
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: {},
      membershipPolicy: {
        ...readProjectMembershipPolicy(config),
        useCaseSensitiveFileNames: true,
      },
      projectRoot: root,
      result,
      tsconfig: config,
    };
    const clock = TestProject.tmpdir("ttsc-validation-clock-");
    const scratch = TestProject.tmpdir("ttsc-validation-cleanup-");
    const trackers: TtscProjectMutationTracker[] = [];
    const restore = new Map<string, Buffer>();
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    try {
      refreshFilesystemClockReference(clock, filesystem);
      const probe = fs.statSync(path.join(clock, "clock-reference"), {
        bigint: true,
      });
      const input = fs.statSync(modules[0]!, { bigint: true });
      assert.equal(probe.dev, input.dev, "one clock dates both files");
      assert.ok(probe.mtimeNs > input.mtimeNs);

      const captured = captureUnitGenerationInputs(cached);
      cached.externalInputSignatures = captured.external.signatures;
      reset();
      const { validation } = captureUniversalHostInputValidation(
        cached,
        modules[0]!,
        {},
      );
      assert.ok(validation);
      assert.equal(counts.reads, hostInputs.length, "one read for each input");
      cached.hostInputValidation = validation;

      const project = await createProjectMutationTracker(
        captured.project.projectDirectories,
        new Set(modules),
        filesystem,
        cached.membershipPolicy,
      );
      trackers.push(project);
      const host = await createHostInputMutationTracker(
        hostInputs,
        filesystem,
        validation.covered,
        "all",
        root,
      );
      trackers.push(host);
      const retained = retainGenerationNotifications({
        cached,
        candidate: undefined,
        host,
        notificationsAvailable: generationNotificationsAvailable(
          project,
          host,
          undefined,
        ),
        project,
        retainNotifications: true,
        retainProjectMembership: true,
        stableProjectSnapshot: true,
      });
      await releaseCaptureResources({
        captureFailed: false,
        clockReferenceDirectory: clock,
        host,
        project,
        retainCandidate: false,
        retainClockReference: true,
        retainHost: retained.host,
        retainProject: retained.project,
        scratchDirectory: scratch,
      });
      assert.equal(fs.existsSync(scratch), false);
      transferCaptureClockReference(cached, clock);

      const generation = Promise.resolve(cached);
      cache.set(key, generation);
      await body({
        action: (file) =>
          selectCachedGenerationAction({
            cache,
            cached,
            environment: {},
            epoch: undefined,
            file,
            generation,
            key,
            source,
          }),
        append: (name) => {
          restore.set(at(name), fs.readFileSync(at(name)));
          fs.appendFileSync(at(name), "// changed\n");
        },
        counts,
        deliver: async (file) => {
          const delivered = await transformTtsc(
            file,
            source,
            options,
            undefined,
            cache,
          );
          assert.equal(delivered?.code, output);
          assert.equal(cache.get(key), generation, "the generation is kept");
        },
        kept: () => cache.get(key) === generation,
        modules,
        reset,
      });
      disposeCachedTransform(cached);
      assert.equal(fs.existsSync(clock), false, "the owner removed its clock");
    } finally {
      disposeCachedTransform(cached);
      resetTtscTransformCache(cache);
      for (const tracker of trackers) tracker.close();
      for (const [file, bytes] of restore) fs.writeFileSync(file, bytes);
      TRANSFORM_RESULT_FILESYSTEM.delete(result);
      disposeFilesystemClockReference(clock);
      await removeCaptureScratch(scratch);
    }
  };

  const ledger = new TestFailureLedger();
  await ledger.rowAsync("inputs that every module shares", () =>
    judge(
      {
        globals: [...globalNames, alias],
        names: moduleNames.slice(0, 8),
        reaches: () => externalNames,
      },
      async ({ action, append, counts, deliver, kept, modules, reset }) => {
        for (const file of modules) await deliver(file);
        reset();
        for (const file of modules) await deliver(file);
        assert.equal(counts.reads, 0, "metadata proves each input");

        touch(globalNames[1]!);
        nextFilesystemTick();
        reset();
        await deliver(modules[0]!);
        assert.equal(counts.reads, 1, "the touched input is read once");
        reset();
        await deliver(modules[1]!);
        assert.equal(counts.reads, 0, "the next module uses the new proof");

        touch(globalNames[0]!);
        nextFilesystemTick();
        reset();
        await deliver(modules[0]!);
        assert.ok(
          counts.reads === 1 || counts.reads === 2,
          `at most one read for each of its two names, not ${counts.reads}`,
        );
        reset();
        await deliver(modules[1]!);
        assert.equal(counts.reads, 0, "both names have a new proof");

        append(globalNames[2]!);
        assert.equal(action(modules[0]!), "capture");
        assert.equal(kept(), false, "the generation is given up");
      },
    ),
  );
  await ledger.rowAsync("an input of its own for each module", () =>
    judge(
      { names: moduleNames, reaches: (index) => [externalNames[index]!] },
      async ({ action, append, counts, deliver, kept, modules, reset }) => {
        for (const file of modules) await deliver(file);
        let reads = 0;
        let stats = 0;
        for (const file of modules) {
          reset();
          await deliver(file);
          reads += counts.reads;
          stats += counts.stats;
          assert.ok(
            counts.metadata <= descriptorNames.length,
            `${counts.metadata} looks at metadata for one module`,
          );
        }
        assert.equal(reads, 0, "metadata proves each input");
        assert.ok(
          stats >= 50 * modules.length,
          "without native events each absent descriptor is looked for",
        );

        append(externalNames[23]!);
        await deliver(modules[0]!);
        append(externalNames[0]!);
        assert.equal(action(modules[0]!), "capture");
        assert.equal(kept(), false, "the generation is given up");
      },
    ),
  );
  await ledger.rowAsync("a system that refuses each watch", () =>
    judge(
      { names: moduleNames, reaches: () => externalNames, refused: true },
      async ({ action, append, counts, deliver, kept, modules, reset }) => {
        for (const file of modules) await deliver(file);
        reset();
        for (const file of modules) await deliver(file);
        const steady = counts.reads / modules.length;

        touch(externalNames[0]!);
        touch(moduleNames[4]!);
        nextFilesystemTick();
        reset();
        await deliver(modules[0]!);
        assert.ok(counts.reads > steady, "the touched inputs are read");
        reset();
        await deliver(modules[1]!);
        assert.ok(counts.reads <= steady, "the next module uses the new proof");

        append(externalNames[0]!);
        assert.equal(action(modules[0]!), "capture");
        assert.equal(kept(), false, "the generation is given up");
      },
    ),
  );
  await ledger.rowAsync("an answer without dependencies that is complete", () =>
    judge(
      { complete: true, names: moduleNames, reaches: () => externalNames },
      async ({ append, counts, deliver, modules, reset }) => {
        for (const file of modules) await deliver(file);
        reset();
        for (const file of modules) await deliver(file);
        assert.equal(counts.reads, 0, "metadata proves each input");

        append(externalNames[0]!);
        await deliver(modules[0]!);
      },
    ),
  );
  ledger.throwIfFailed("a cached delivery reused or renewed wrongly");
}
