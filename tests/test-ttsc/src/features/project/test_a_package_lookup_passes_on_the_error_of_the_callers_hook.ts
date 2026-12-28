import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";

import { resolveNativePackagePath } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveNativePackagePath";
import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an error that the caller's own resolve hook throws leaves a package
 * lookup unchanged.
 *
 * The lookup also inspects the way to the package, and refuses or skips one
 * whose path is no text. A program whose hook refuses a package has to read its
 * own reason, not a line about a path that it never asked for.
 *
 * 1. Refuse a package in a hook, with an error of its own and with one that looks
 *    like a failed call of the file system: the same error object arrives.
 * 2. On Linux, refuse a package whose physical path is no text in the same ways,
 *    beside a file that has the text of that path.
 * 3. Let the hook pass the lookup on: the package is found.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lookup runs over Node's own resolver and a registered hook; its result or its error is observed.
 * @evidence contracts/testing.md#independent-expectations The case creates both errors and compares them by identity. A line about a skipped package fails the row.
 * @evidence contracts/testing.md#distinguishing-cases An error of the hook against one that looks like Node's failed lookup, an ordinary package against one whose path the lookup would refuse itself, and a hook that refuses nothing.
 * @evidence contracts/testing.md#execution-ownership A unit in one temporary project that removes its raw entries itself. No compiler starts, and a Node whose lookups pass over hooks has nothing to judge.
 */
export function test_a_package_lookup_passes_on_the_error_of_the_callers_hook(): void {
  if (!RuntimeLoaderCapabilities.requireResolveConsultsHooks()) return;
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "node_modules/preset/ordinary.json": "{}",
      "node_modules/preset/package.json": JSON.stringify({
        name: "preset",
        exports: {
          "./ordinary": "./ordinary.json",
          "./raw": "./raw.json",
        },
      }),
      "tsconfig.json": "{}",
    }),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  const preset = path.join(root, "node_modules", "preset");
  const ordinary = path.join(preset, "ordinary.json");
  const alias = path.join(preset, "raw.json");
  const raw = Buffer.concat([
    Buffer.from(`${preset}/target-`),
    Buffer.from([0xff]),
    Buffer.from(".json"),
  ]);
  const linux = process.platform === "linux";
  if (linux) {
    fs.writeFileSync(raw, "{}");
    fs.symlinkSync(raw, alias);
    fs.writeFileSync(path.join(preset, "target-\ufffd.json"), "{}");
  }
  const find = (specifier: string): string =>
    resolveNativePackagePath(
      createRequire(tsconfig),
      tsconfig,
      specifier,
      "extended config",
      (line) => assert.fail(line),
    );

  let refusal: Error | undefined;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (refusal !== undefined && specifier.startsWith("preset/"))
        throw refusal;
      return next(specifier, context);
    },
  });
  const ledger = new TestFailureLedger();
  try {
    // 1 and 2.
    for (const [specifier, location] of [
      ["preset/ordinary", ordinary],
      ...(linux ? [["preset/raw", alias] as const] : []),
    ] as const)
      for (const refused of [
        new Error("caller resolver refused the selection"),
        Object.assign(new Error("caller resolver found nothing"), {
          code: "ENOENT",
          path: location,
          syscall: "lstat",
        }),
      ])
        ledger.row(`${specifier}: ${refused.message}`, () => {
          refusal = refused;
          assert.throws(
            () => find(specifier),
            (error) => error === refused,
          );
        });

    // 3.
    ledger.row("a hook that refuses nothing", () => {
      refusal = undefined;
      assert.equal(find("preset/ordinary"), ordinary);
    });
  } finally {
    hooks.deregister();
    if (linux) {
      fs.unlinkSync(alias);
      fs.unlinkSync(raw);
    }
  }
  ledger.throwIfFailed("the error of a caller's hook was replaced");
}
