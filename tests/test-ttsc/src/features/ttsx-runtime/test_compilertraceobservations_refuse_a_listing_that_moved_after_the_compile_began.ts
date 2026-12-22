import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a project's directory listings are recorded only when they are the
 * ones its compile read.
 *
 * The runtime records a compile's observations after it ends: at publication,
 * or in the next run when the program ended first and the build was parked.
 * File hashes were ordered against the clock reference minted before the
 * compile, but listings were taken as they stood then. A source added after the
 * compile was recorded as listed, so later runs reused a build that never
 * compiled it, and hid its type errors.
 *
 * 1. Mint a reference after writing a project, and observe it against that
 *    reference: the include directory's listing is recorded.
 * 2. Add a source, and observe against the same reference: the listing is refused
 *    as one that moved after it.
 * 3. Mint a reference after the addition: the listing, now with the source, is
 *    recorded.
 * 4. Reach the listed file through a link, then point the link at an equally old
 *    folder: the first is recorded and the second refused (samchon/ttsc#2807).
 *
 * @evidence contracts/testing.md#behavioral-verification The real observation over a real project directory, ordered by real clock references, is the observed behavior.
 * @evidence contracts/testing.md#independent-expectations Adding an entry restamps its directory, so the same listing is ordered before one reference and after the other.
 * @evidence contracts/testing.md#distinguishing-cases The same project is recorded, refused and recorded again, depending only on whether its directory moved after the reference.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary project and removes it.
 */
export function test_compilertraceobservations_refuse_a_listing_that_moved_after_the_compile_began(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-listing-order-"));
  try {
    const config = path.join(root, "tsconfig.json");
    fs.writeFileSync(
      config,
      JSON.stringify({ compilerOptions: { types: [] }, include: ["src"] }),
    );
    const source = path.join(root, "src", "main.ts");
    fs.mkdirSync(path.dirname(source));
    fs.writeFileSync(source, "export const main = 1;\n");
    const references = path.join(root, "references");
    fs.mkdirSync(references);
    // Each reference must be strictly newer than every stamp before it.
    const mint = () => {
      nextFilesystemTick();
      const minted = PluginContentIdentities.mintReference(references);
      nextFilesystemTick();
      return minted;
    };
    const observe = (stamped: ReadonlyMap<bigint, bigint>, file = source) => {
      const contents = RuntimeInputContents.open(
        config,
        undefined,
        undefined,
        stamped,
      );
      try {
        return CompilerTraceObservations.observe({
          output: `${file}\n`,
          configPaths: [config],
          configInputs: [],
          compilerArgs: [],
          contents,
        });
      } finally {
        contents.close();
      }
    };
    const listing = (
      observations: ReturnType<typeof observe>,
    ): readonly string[] | undefined =>
      observations?.[path.dirname(source)]?.accessibleEntries?.files;

    const before = mint();
    assert.deepEqual(listing(observe(before)), ["main.ts"]);

    fs.writeFileSync(
      path.join(path.dirname(source), "added.ts"),
      "export const added: string = 1;\n",
    );
    assert.throws(
      () => observe(before),
      (error) =>
        error instanceof RuntimeInputContents.UnsettledInput &&
        error.unreferenced === false,
      "a listing that moved after the reference is not the compile's",
    );

    assert.deepEqual([...(listing(observe(mint())) ?? [])].sort(), [
      "added.ts",
      "main.ts",
    ]);

    // A listed file reached through a link: its new target is as old as the
    // reference, so only the link shows that the compile read another file.
    const linked = path.join(root, "linked");
    const point = (target: string): void =>
      fs.symlinkSync(target, linked, "junction");
    const other = path.join(root, "other");
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, "main.ts"), "export const main = 2;\n");
    fs.writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: { types: [] },
        files: ["linked/main.ts"],
      }),
    );
    point(path.dirname(source));
    const spelled = path.join(linked, "main.ts");
    const compiled = mint();
    assert.deepEqual(observe(compiled, spelled)?.[spelled]?.realpath, {
      ok: true,
      path: fs.realpathSync.native(source),
    });
    if (process.platform === "win32") fs.rmdirSync(linked);
    else fs.unlinkSync(linked);
    point(other);
    assert.throws(
      () => observe(compiled, spelled),
      RuntimeInputContents.UnsettledInput,
      "a link that moved after the reference named another file",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
