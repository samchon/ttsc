import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the loader asks Node only for files that exist.
 *
 * Node answers an extensionless ESM import with an expensive error, and every
 * test worker imports hundreds of modules that way.
 *
 * 1. Resolve extensionless, exact, folder, package and missing specifiers for an
 *    import and a `require()`, and record what Node was asked.
 * 2. Resolve sources of this checkout for both kinds of module without asking
 *    Node, and require Node's own error for what is no source.
 * 3. Ask for the package type of folders that share a manifest, and count the
 *    manifests read for lasting and for temporary folders.
 *
 * @evidence contracts/testing.md#behavioral-verification The repository's own loader functions run over real files; only Node's next resolver and the manifest reader are supplied.
 * @evidence contracts/testing.md#independent-expectations The expected requests are the authored file names as URLs or paths, and the read counts follow from the folder tree.
 * @evidence contracts/testing.md#distinguishing-cases An exact extensionless file beside its `.ts` neighbor, a folder with an index, a missing file, both module kinds and a manifest added to a temporary folder each change the answer.
 * @evidence contracts/testing.md#execution-ownership A test-ttsc unit over the repository's own loader; no module is loaded and no process starts.
 */
export async function test_typescript_loader_finds_a_source_without_a_failed_lookup(): Promise<void> {
  const { createPackageTypes, resolve } = (await import(
    pathToFileURL(
      path.join(TestProject.WORKSPACE_ROOT, "config", "typescript-loader.mjs"),
    ).href
  )) as ILoader;

  const root = TestProject.tmpdir("ttsc-typescript-loader-");
  TestProject.writeFiles(root, {
    "entry.ts": "",
    "main.ts": "",
    "main.js": "",
    "folder/index.ts": "",
    tool: "",
    "tool.ts": "",
  });
  const missing = new Error("not found");
  /** What Node was asked, in order; `finds` are the requests it answers. */
  const ask = (
    specifier: string,
    conditions: readonly string[],
    finds: readonly string[],
  ): string[] => {
    const asked: string[] = [];
    const run = (): unknown =>
      resolve(
        specifier,
        {
          conditions,
          parentURL: pathToFileURL(path.join(root, "entry.ts")).href,
        },
        (next) => {
          asked.push(next);
          if (finds.includes(next)) return next;
          throw missing;
        },
      );
    if (finds.length) assert.equal(run(), finds[0], specifier);
    else assert.throws(run, (error) => error === missing, specifier);
    return asked;
  };
  const url = (file: string): string =>
    pathToFileURL(path.join(root, file)).href;

  for (const [specifier, found] of [
    ["./main", url("main.ts")],
    ["./folder", url("folder/index.ts")],
    ["./tool", "./tool"],
    ["./main.js", "./main.js"],
    ["package", "package"],
    [path.join(root, "main"), url("main.ts")],
  ] as const)
    assert.deepEqual(ask(specifier, ["import"], [found]), [found], specifier);
  assert.deepEqual(ask("./absent", ["import"], []), ["./absent"]);

  const required = path.join(root, "main.ts");
  assert.deepEqual(ask("./main", ["require"], ["./main"]), ["./main"]);
  assert.deepEqual(ask("./main", ["require"], [required]), [
    "./main",
    required,
  ]);
  assert.deepEqual(ask("./absent", ["require"], []), ["./absent"]);

  // Node is asked nothing about a source of the checkout, but still decides
  // what no source answers.
  const source = (...names: string[]): string =>
    pathToFileURL(path.join(import.meta.dirname, "..", "..", ...names)).href;
  for (const [conditions, specifier, found] of [
    ["import", "../../internal/answerCommands", ["internal/answerCommands.ts"]],
    ["require", "../../internal/answerCommands", ["internal/answerCommands.ts"]],
    ["import", "../..", ["index.ts"]],
  ] as const)
    assert.deepEqual(
      resolve(
        specifier,
        { conditions: [conditions], parentURL: import.meta.url },
        () => assert.fail(`Node was asked for ${specifier}`),
      ),
      { shortCircuit: true, url: source(...found) },
    );
  for (const specifier of ["../../internal/absent", "../../internal", "node:fs"])
    assert.throws(
      () =>
        resolve(
          specifier,
          { conditions: ["import"], parentURL: import.meta.url },
          () => {
            throw missing;
          },
        ),
      (error) => error === missing,
      specifier,
    );

  const at = (...names: string[]): string => path.join(root, ...names);
  const manifests = new Map<string, { type: string }>([
    [at("package"), { type: "module" }],
  ]);
  const read: string[] = [];
  const typeOf = createPackageTypes(
    (directory) => directory.startsWith(at("package", "src")),
    (directory) => {
      read.push(directory);
      return manifests.get(directory);
    },
  );
  assert.equal(typeOf(at("package", "src", "a")), "module");
  assert.deepEqual(read.splice(0), [
    at("package", "src", "a"),
    at("package", "src"),
    at("package"),
  ]);
  assert.equal(typeOf(at("package", "src", "a")), "module");
  assert.equal(typeOf(at("package", "src", "b")), "module");
  assert.deepEqual(read.splice(0), [at("package", "src", "b")]);

  assert.equal(typeOf(at("package", "fixture")), "module");
  manifests.set(at("package", "fixture"), { type: "commonjs" });
  assert.equal(typeOf(at("package", "fixture")), "commonjs");
}

interface ILoader {
  createPackageTypes(
    isLasting: (directory: string) => boolean,
    read: (directory: string) => { type?: string } | undefined,
  ): (directory: string) => string | undefined;
  resolve(
    specifier: string,
    context: { conditions: readonly string[]; parentURL: string },
    nextResolve: (specifier: string) => unknown,
  ): unknown;
}
