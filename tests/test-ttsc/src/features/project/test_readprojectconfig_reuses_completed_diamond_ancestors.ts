import { Session } from "node:inspector/promises";
import { isMainThread } from "node:worker_threads";

import { readJsoncFile } from "../../../../../packages/ttsc/src/compiler/internal/project/readJsoncFile";
import { resolveTsconfigExtends } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveTsconfigExtends";
import { ParsedTexts } from "../../../../../packages/ttsc/src/internal/ParsedTexts";
import { PluginPackageResolution } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginPackageResolution";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import {
  assert,
  fs,
  path,
  readProjectConfig,
} from "../../internal/project-unit";

/**
 * Verifies one project read evaluates completed diamond ancestors once.
 *
 * Each layer adds two configs and doubles the paths to the base.
 *
 * 1. Check V8 call counts and their reset on a separate project.
 * 2. Count reads and resolutions and check merge order at each depth.
 * 3. Check both loader selections and discovery reads (samchon/ttsc#2873).
 * 4. Edit inputs and check which operation sees the new bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification V8 counts readJsoncFile and resolveTsconfigExtends calls during readProjectConfig. Assertions check inherited values, resolved paths and configPaths order. The loader selects the project twice over shared texts and records hashes and physical paths.
 * @evidence contracts/testing.md#independent-expectations Two direct calls per function followed by no calls check counting and reset. V8 groups calls to each function across all paths. The singleton needs one read and no resolution. For d >= 0, the entry and base plus two files per layer give 2d+2 reads. Each non-base file declares two edges, giving 4d+2 resolutions. The last application of the shared base puts it between the left and right configs.
 * @evidence contracts/testing.md#distinguishing-cases The singleton, duplicate bases and diamonds of depths one and six distinguish independent reads, immediate reuse and recursive reuse. Loader counts separate repeated selection from repeated parsing. Edits distinguish sharing within an operation from reuse across operations. Other project units cover shared ancestor observations and invalid configs.
 * @evidence contracts/testing.md#execution-ownership The unit runner invokes this export. runCoverageCase checks completion and exit of a fresh worker so earlier cases cannot affect its counters. The worker uses temporary projects and disconnects its inspector in finally. Neither load starts a compiler or plugin host.
 */
export async function test_readprojectconfig_reuses_completed_diamond_ancestors(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const calibration = TestProject.createProject({
    "entry.json": '{"extends":"./base.json"}',
    "base.json": "{}",
  });
  const calibrationFile = path.join(calibration, "entry.json");
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-config-dag-"));
  const session = new Session();
  const failures: Error[] = [];
  const check = (name: string, operation: () => void): void => {
    try {
      operation();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  const write = (name: string, value: unknown): void => {
    fs.writeFileSync(path.join(root, name), JSON.stringify(value));
  };
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
    const takeCounts = async () => {
      const { result } = await session.post("Profiler.takePreciseCoverage");
      const calls = (name: string): number => {
        const scripts = result.filter((script) =>
          script.url.replaceAll("\\", "/").endsWith(`/${name}.ts`),
        );
        assert.ok(scripts.length <= 1, `duplicate script for ${name}`);
        const functions =
          scripts[0]?.functions.filter(
            (entry) => entry.functionName === name,
          ) ?? [];
        assert.ok(functions.length <= 1, `duplicate function ${name}`);
        return functions[0]?.ranges[0]!.count ?? 0;
      };
      return [calls("readJsoncFile"), calls("resolveTsconfigExtends")] as const;
    };
    for (let i = 0; i < 2; i++) {
      readJsoncFile(calibrationFile);
      resolveTsconfigExtends(calibrationFile, "./base.json");
    }
    assert.deepEqual(await takeCounts(), [2, 2], "imprecise config counters");
    assert.deepEqual(await takeCounts(), [0, 0], "counters did not reset");
    for (const depth of [-1, 0, 1, 6]) {
      write("base.json", {
        compilerOptions: { strict: true, outDir: "${configDir}/out" },
      });
      for (let level = 1; level <= depth; level++) {
        for (const branch of ["a", "b"]) {
          write(`${branch}${level}.json`, {
            extends:
              level === 1
                ? ["./base.json", "./base.json"]
                : [`./a${level - 1}.json`, `./b${level - 1}.json`],
            compilerOptions: {
              target: branch === "a" ? "ES2019" : "ES2020",
            },
          });
        }
      }
      write("entry.json", {
        ...(depth < 0
          ? {}
          : {
              extends:
                depth === 0
                  ? ["./base.json", "./base.json"]
                  : [`./a${depth}.json`, `./b${depth}.json`],
            }),
      });
      const result = readProjectConfig({
        tsconfig: path.join(root, "entry.json"),
      });
      const [reads, resolutions] = await takeCounts();
      check(`depth ${depth} unique reads`, () => {
        assert.equal(reads, depth < 0 ? 1 : 2 * depth + 2);
      });
      check(`depth ${depth} declared edges`, () => {
        assert.equal(resolutions, depth < 0 ? 0 : 4 * depth + 2);
      });
      check(`depth ${depth} merged values and order`, () => {
        const expected: string[] = [];
        for (let level = depth; level > 0; level--)
          expected.push(path.join(root, `a${level}.json`));
        if (depth >= 0) expected.push(path.join(root, "base.json"));
        for (let level = 1; level <= depth; level++)
          expected.push(path.join(root, `b${level}.json`));
        expected.push(path.join(root, "entry.json"));
        assert.deepEqual(result.configPaths, expected);
        assert.equal(result.configInputsComplete, true);
        assert.equal(
          result.compilerOptions.strict,
          depth < 0 ? undefined : true,
        );
        assert.equal(
          result.compilerOptions.outDir,
          depth < 0 ? undefined : path.join(root, "out"),
        );
        assert.equal(
          result.compilerOptions.target,
          depth > 0 ? "ES2020" : undefined,
        );
      });
    }
    const loaded = loadProjectPlugins({
      binary: "",
      entries: false,
      tsconfig: path.join(root, "entry.json"),
    });
    const coverage = await session.post("Profiler.takePreciseCoverage");
    for (const [file, functionName, expected] of [
      ["readProjectConfig", "readProjectConfig", 2],
      ["readJsoncFile", "readJsoncFile", 28],
      // The second selection proves the first over the same texts.
      ["parseJsonc", "parseJsonc", 14],
      ["resolveTsconfigExtends", "resolveTsconfigExtends", 52],
      // The disk is asked when the load opens and when it closes.
      ["RuntimeFilesystem", "readObservedRegularFile", 28],
    ] as const) {
      check(`loader retains independent ${functionName} observations`, () => {
        const counts = coverage.result
          .filter((script) =>
            script.url.replaceAll("\\", "/").endsWith(`/${file}.ts`),
          )
          .flatMap((script) => script.functions)
          .filter((entry) => entry.functionName === functionName)
          .map((entry) => entry.ranges[0]!.count);
        assert.deepEqual(counts, [expected]);
      });
    }
    // Discovery takes the hashed bytes too: the config and both manifests are
    // read when the load opens and when it closes (samchon/ttsc#2873).
    const app = path.join(root, "app");
    const dependency = path.join(app, "node_modules", "dep");
    fs.mkdirSync(dependency, { recursive: true });
    write("app/tsconfig.json", {});
    write("app/package.json", { dependencies: { dep: "1" } });
    write("app/node_modules/dep/package.json", { name: "dep" });
    const discovered = loadProjectPlugins({
      binary: "",
      tsconfig: path.join(app, "tsconfig.json"),
    });
    const { result: observed } = await session.post(
      "Profiler.takePreciseCoverage",
    );
    check("one discovery reads each file as often as its proof needs", () => {
      assert.deepEqual(discovered.nativePlugins, []);
      assert.deepEqual(
        [
          path.join(app, "package.json"),
          path.join(dependency, "package.json"),
        ].filter((file) => discovered.hostInputHashes[file] === undefined),
        [],
      );
      assert.equal(
        observed
          .filter(({ url }) =>
            url.replaceAll("\\", "/").endsWith("/RuntimeFilesystem.ts"),
          )
          .flatMap(({ functions }) => functions)
          .filter(
            ({ functionName }) => functionName === "readObservedRegularFile",
          )
          .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0),
        6,
      );
    });
    check("one operation reads a file once, and the next one again", () => {
      const tsconfig = path.join(root, "entry.json");
      const strict = (texts: ParsedTexts) =>
        readProjectConfig({ tsconfig }, undefined, texts).compilerOptions
          .strict;
      const texts = new ParsedTexts();
      assert.equal(strict(texts), true);
      write("base.json", { compilerOptions: { strict: false } });
      assert.equal(strict(texts), true, "the ancestor the operation read");
      assert.equal(strict(new ParsedTexts()), false, "the edited ancestor");

      const manifest = path.join(root, "package.json");
      const read = () =>
        PluginPackageResolution.readPackageManifest(manifest, texts);
      assert.equal(read(), undefined);
      assert.throws(() => texts.bytes(manifest), { code: "ENOENT" });
      write("package.json", { name: "first" });
      const first = read();
      assert.deepEqual(first, { name: "first" }, "an absence is not kept");
      write("package.json", { name: "other" });
      assert.equal(read(), first);
      assert.equal(texts.bytes(manifest)?.toString(), '{"name":"first"}');
      assert.throws(
        () => texts.of(manifest, () => assert.fail("another grammar")),
        /another grammar/,
      );
      fs.rmSync(manifest);
      assert.equal(read(), undefined, "an absent manifest has no value");
    });
    check("loader preserves the accepted config and host-input proof", () => {
      assert.deepEqual(loaded.nativePlugins, []);
      assert.equal(loaded.discoveryInputsComplete, true);
      assert.equal(loaded.project.compilerOptions.strict, true);
      assert.equal(loaded.project.compilerOptions.target, "ES2020");
      assert.equal(loaded.project.configPaths.length, 14);
      for (const file of loaded.project.configPaths) {
        assert.ok(loaded.hostInputs.includes(file));
        assert.equal(typeof loaded.hostInputHashes[file], "string");
        assert.equal(loaded.hostInputRealpaths[file], fs.realpathSync(file));
      }
    });
  } finally {
    try {
      await session.post("Profiler.stopPreciseCoverage");
      await session.post("Profiler.disable");
    } finally {
      session.disconnect();
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(failures, "config diamond reuse failed");
}
