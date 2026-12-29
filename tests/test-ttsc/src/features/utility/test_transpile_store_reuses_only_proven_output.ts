import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the loaders compile a source once for every process that runs it,
 * because each test worker and each Node child of a test loads the product's
 * sources again.
 *
 * 1. Compile one source through a counting compiler, then open the store as a
 *    second process would and require the same output without a compiler.
 * 2. Edit the source, damage its entry in four ways and change the compiler
 *    version, and require one new compilation with the right output each time.
 * 3. Derive a fixture outside the stored tree and use a store that cannot be
 *    written, and require output but no entry.
 * 4. Load a source through the loader itself and require that a second process
 *    finds the output in the shared store without a compiler. Its map names the
 *    source but does not repeat it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real store reads and writes files in an owned root through its public constructor, and the real loader fills the store of this checkout.
 * @evidence contracts/testing.md#independent-expectations The authored compiler returns its input, module kind and version, so every expected output is spelled from the case's own inputs. A counter of compiler calls, not elapsed time, states the reuse.
 * @evidence contracts/testing.md#distinguishing-cases Same input, another module kind, an edited source, an empty, a truncated, an altered and a foreign entry, another compiler version, a dependency or cache folder, a file outside the checkout and an unwritable store each change the decision to reuse, compile or store.
 * @evidence contracts/testing.md#execution-ownership A test-ttsc unit over the repository's own loader. An authored compiler stands for TypeScript, and no process starts.
 */
export async function test_transpile_store_reuses_only_proven_output(): Promise<void> {
  const config = path.join(TestProject.WORKSPACE_ROOT, "config");
  const { createTranspileStore } = (await import(
    pathToFileURL(path.join(config, "transpile-store.mjs")).href
  )) as { createTranspileStore: (props: IStoreProps) => IStore };

  const checkout = TestProject.tmpdir("ttsc-transpile-store-");
  const directory = path.join(checkout, "node_modules", ".cache", "store");
  let compiled = 0;
  const open = (props: Partial<IStoreProps> = {}): IStore => {
    const version = props.version ?? "1.0.0";
    return createTranspileStore({
      checkout,
      directory,
      version,
      load: () => ({
        JsxEmit: { ReactJSX: "jsx" },
        ModuleKind: { CommonJS: "cjs", ESNext: "esm" },
        ScriptTarget: { ESNext: "latest" },
        transpileModule: (
          source: string,
          options: { compilerOptions: { module: string } },
        ) => {
          compiled++;
          return {
            outputText: `${version}:${options.compilerOptions.module}:${source}`,
          };
        },
      }),
      ...props,
    });
  };
  /** Transpile as a fresh process; require its output and compiler calls. */
  const expect = (
    label: string,
    file: string,
    output: string,
    compilations: number,
    props: Partial<IStoreProps> & { module?: string } = {},
  ): void => {
    const { module = "ESNext", ...selected } = props;
    const before = compiled;
    assert.equal(open(selected).transpile(file, { module }), output, label);
    assert.equal(compiled - before, compilations, label);
  };
  const entries = (): string[] =>
    fs.existsSync(directory)
      ? fs
          .readdirSync(directory, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => path.join(entry.parentPath, entry.name))
      : [];

  const source = path.join(checkout, "src", "main.ts");
  TestProject.writeFiles(checkout, {
    "src/main.ts": "one",
    "src/other.ts": "other",
  });
  expect("first use", source, "1.0.0:esm:one", 1);
  expect("second process", source, "1.0.0:esm:one", 0);
  const [entry] = entries();
  assert.ok(entry);
  expect("other module kind", source, "1.0.0:cjs:one", 1, {
    module: "CommonJS",
  });
  expect("both kinds are kept", source, "1.0.0:esm:one", 0);

  fs.writeFileSync(source, "two");
  expect("edited source", source, "1.0.0:esm:two", 1);
  expect("edited source, second process", source, "1.0.0:esm:two", 0);
  assert.equal(entries().length, 2, "an edit overwrites its entry");

  const intact = fs.readFileSync(entry, "utf8");
  const other = path.join(checkout, "src", "other.ts");
  expect("neighbor", other, "1.0.0:esm:other", 1);
  const foreign = entries().find((file) =>
    fs.readFileSync(file, "utf8").endsWith(":other"),
  );
  assert.ok(foreign);
  const ledger = new TestFailureLedger();
  for (const [label, damaged] of [
    ["empty entry", ""],
    ["truncated entry", intact.slice(0, -1)],
    ["altered entry", intact.replace(/two$/, "six")],
    ["foreign entry", fs.readFileSync(foreign, "utf8")],
  ] as const)
    ledger.row(label, () => {
      assert.notEqual(damaged, intact);
      fs.writeFileSync(entry, damaged);
      expect(label, source, "1.0.0:esm:two", 1);
      assert.equal(fs.readFileSync(entry, "utf8"), intact);
    });
  ledger.throwIfFailed("a damaged entry was served or kept");

  expect("other compiler", source, "2.0.0:esm:two", 1, { version: "2.0.0" });
  assert.equal(entries().length, 1, "a new compiler retires the old entries");

  const outside = TestProject.tmpdir("ttsc-transpile-outside-");
  for (const [label, file] of [
    ["dependency", path.join(checkout, "node_modules", "dep", "index.ts")],
    ["fixture", path.join(checkout, ".cache", "fixture-Ab12", "main.ts")],
    ["outside", path.join(outside, "main.ts")],
  ] as const)
    ledger.row(label, () => {
      TestProject.writeFiles(path.dirname(file), {
        [path.basename(file)]: label,
      });
      expect(label, file, `2.0.0:esm:${label}`, 1, { version: "2.0.0" });
      expect(label, file, `2.0.0:esm:${label}`, 1, { version: "2.0.0" });
    });
  ledger.throwIfFailed("a temporary source was served from the store");
  assert.equal(entries().length, 1, "temporary sources leave no entry");
  expect("unwritable store", source, "1.0.0:esm:two", 1, {
    directory: source,
  });

  const loaded = path.join(TestProject.TEST_PACKAGE_ROOT, "src", "index.ts");
  const { load } = (await import(
    pathToFileURL(path.join(config, "typescript-loader.mjs")).href
  )) as { load: (url: string, context: object, next: unknown) => object };
  const { version } = createRequire(path.join(config, "package.json"))(
    "typescript/package.json",
  ) as { version: string };
  const second = createTranspileStore({
    checkout: TestProject.WORKSPACE_ROOT,
    directory: path.join(
      TestProject.WORKSPACE_ROOT,
      "node_modules",
      ".cache",
      "ttsc-test-modules",
    ),
    version,
    load: () => assert.fail("the loader left no entry"),
  });
  const served = load(pathToFileURL(loaded).href, {}, () =>
    assert.fail("not compiled"),
  );
  const output = second.transpile(loaded, { module: "ESNext" });
  assert.deepEqual(served, {
    format: "module",
    shortCircuit: true,
    source: output,
  });
  const [, encoded] = output.split(
    "//# sourceMappingURL=data:application/json;base64,",
  );
  assert.ok(encoded, "the output carries its map");
  const map = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as {
    sources: string[];
    sourcesContent?: string[];
  };
  assert.deepEqual(map.sources, ["index.ts"]);
  assert.equal(map.sourcesContent, undefined, "Node decodes no source text");
}

interface IStoreProps {
  checkout: string;
  directory: string;
  version: string;
  load: () => unknown;
}

interface IStore {
  transpile(filename: string, options: { module: string }): string;
}
