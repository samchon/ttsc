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
 *    import, and record what Node was asked.
 * 2. Resolve a found, a refused and a missing one for a `require()`, which asks
 *    Node first.
 *
 * @evidence contracts/testing.md#behavioral-verification The repository's own loader function runs over real files; only Node's next resolver is supplied.
 * @evidence contracts/testing.md#independent-expectations The expected requests are the authored file names as URLs or paths.
 * @evidence contracts/testing.md#distinguishing-cases An exact extensionless file beside its `.ts` neighbor, a folder with an index, a missing file and both module kinds each change the answer.
 * @evidence contracts/testing.md#execution-ownership A test-ttsc unit over the repository's own loader; no module is loaded and no process starts.
 */
export async function test_typescript_loader_finds_a_source_without_a_failed_lookup(): Promise<void> {
  const { resolve } = (await import(
    pathToFileURL(
      path.join(TestProject.WORKSPACE_ROOT, "config", "typescript-loader.mjs"),
    ).href
  )) as ILoader;

  const root = TestProject.tmpdir("ttsc-typescript-loader-");
  TestProject.writeFiles(root, {
    "entry.ts": "",
    "main.ts": "",
    "main.js": "",
    "view.tsx": "",
    "view.js": "",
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
    ["./view", url("view.tsx")],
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
}

interface ILoader {
  resolve(
    specifier: string,
    context: { conditions: readonly string[]; parentURL: string },
    nextResolve: (specifier: string) => unknown,
  ): unknown;
}
