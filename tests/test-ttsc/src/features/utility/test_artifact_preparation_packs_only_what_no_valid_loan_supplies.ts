import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerArchives } from "../../../../utils/src/CompilerArchives";
import { CompilerArtifactPreparation } from "../../../../utils/src/CompilerArtifactPreparation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an artifact preparation packs only what no valid loan supplies, and
 * packs nothing for a loan or a manifest that it cannot prove.
 *
 * Packing the toolchain takes most of the time of an installed suite. An
 * archive of other bytes would install a compiler that no commit holds.
 *
 * 1. Prepare from no archive, from complete artifacts and from a borrowed
 *    compiler, and compare what each request packs.
 * 2. Damage or misname the borrowed archive, and require a refusal before any
 *    pack.
 * 3. Damage the manifests of the packages, and require the same.
 *
 * @evidence contracts/testing.md#behavioral-verification CompilerArtifactPreparation, whose CommonJS runtime the real E2E child loads, decides over archives that the actual CompilerArchives owner lent.
 * @evidence contracts/testing.md#independent-expectations The packed directories and the returned artifacts are literals, and each refused request differs from the accepted loan in one authored change.
 * @evidence contracts/testing.md#distinguishing-cases No, a complete and a partial supply differ; so do changed, missing, equal but replaced, repeated and foreign archives, and manifests without a name, without a file and without valid JSON.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over small files of its own; the supplied producers write a few bytes, and nothing is packed or installed.
 */
export async function test_artifact_preparation_packs_only_what_no_valid_loan_supplies(): Promise<void> {
  const ledger = new TestFailureLedger();

  await ledger.rowAsync("no archive", async () => {
    const fixture = createFixture();
    const result = await fixture.prepare();
    assert.deepEqual(fixture.packed, ["whole toolchain", "packages/evidence"]);
    assert.equal(result.toolchain[0]!.name, "standalone");
  });
  await ledger.rowAsync("complete artifacts", async () => {
    const fixture = createFixture();
    const supplied = {
      toolchain: [{ name: "already-packed", archive: "caller-owned" }],
      artifact: { name: "@ttsc/evidence", archive: "caller-evidence" },
    };
    assert.deepEqual(await fixture.prepare(supplied), supplied);
    assert.deepEqual(fixture.packed, []);
  });
  await ledger.rowAsync("a borrowed compiler", async () => {
    const fixture = createFixture();
    const result = await fixture.prepare({
      borrowedCompilerArchives: [fixture.lent],
    });
    assert.deepEqual(fixture.packed, ["packages/plugin", "packages/evidence"]);
    assert.deepEqual(result.toolchain[0], {
      name: "unit-compiler",
      archive: fixture.lent.archive,
    });
    assert.equal(
      fs.readFileSync(fixture.lent.archive, "utf8"),
      "authored archive",
    );
  });

  const unproven = /[Bb]orrowed|Duplicate|manifest name/;
  for (const [name, refusal, damage] of [
    [
      "a changed archive",
      unproven,
      ({ lent }) => fs.writeFileSync(lent.archive, "bad"),
    ],
    ["a missing archive", /ENOENT/, ({ lent }) => fs.unlinkSync(lent.archive)],
    [
      "an equal archive in its place",
      unproven,
      ({ lent }) => {
        const replacement = lent.archive + ".replacement";
        fs.writeFileSync(replacement, "authored archive");
        fs.unlinkSync(lent.archive);
        fs.renameSync(replacement, lent.archive);
      },
    ],
    ["one archive twice", unproven, ({ lent }) => [lent, lent]],
    [
      "an archive of a foreign package",
      unproven,
      ({ lent }) => [{ ...lent, directory: "packages/foreign" }],
    ],
    [
      "another digest",
      unproven,
      ({ lent }) => [{ ...lent, sha256: "different authored digest" }],
    ],
    [
      "another package name",
      unproven,
      ({ lent }) => [{ ...lent, name: "wrong package" }],
    ],
    [
      "a number as the name of the plugin",
      unproven,
      ({ plugin }) => fs.writeFileSync(plugin, '{"name":42}'),
    ],
    [
      "a number as the name of the compiler",
      unproven,
      ({ compiler }) => fs.writeFileSync(compiler, '{"name":42}'),
    ],
    [
      "no name of the plugin",
      unproven,
      ({ plugin }) => fs.writeFileSync(plugin, "{}"),
    ],
    [
      "no manifest of the plugin",
      /ENOENT/,
      ({ plugin }) => fs.unlinkSync(plugin),
    ],
    [
      "a cut manifest of the plugin",
      SyntaxError,
      ({ plugin }) => fs.writeFileSync(plugin, "{"),
    ],
  ] as [
    string,
    RegExp | typeof SyntaxError,
    (
      fixture: ReturnType<typeof createFixture>,
    ) => readonly CompilerArchives.Artifact[] | void,
  ][])
    await ledger.rowAsync(name, async () => {
      const fixture = createFixture();
      const borrowedCompilerArchives = damage(fixture) ?? [fixture.lent];
      await assert.rejects(
        async () => fixture.prepare({ borrowedCompilerArchives }),
        refusal,
      );
      assert.deepEqual(fixture.packed, []);
    });
  ledger.throwIfFailed("a preparation packed or accepted the wrong artifacts");
}

type Request = Parameters<typeof CompilerArtifactPreparation.prepare>[0];

/** Two packages, a borrowed archive of the first, and producers that count. */
function createFixture() {
  const repository = TestProject.tmpdir("artifact-preparation-");
  TestProject.writeFiles(repository, {
    "packages/compiler/package.json":
      '{"name":"unit-compiler","version":"1.0.0"}',
    "packages/plugin/package.json": '{"name":"unit-plugin"}',
    "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
  });
  const owner = CompilerArchives.create({
    repository,
    output: TestProject.tmpdir("artifact-preparation-lent-"),
    directories: ["packages/compiler"],
    produce: (_directory, archive) =>
      fs.writeFileSync(archive, "authored archive", { flag: "wx" }),
    retain: () => {},
  });
  const packed: string[] = [];
  return {
    compiler: path.join(repository, "packages/compiler/package.json"),
    plugin: path.join(repository, "packages/plugin/package.json"),
    lent: owner.borrow().artifacts[0]!,
    packed,
    prepare: (supplied: Omit<Request, "repository" | "root"> = {}) =>
      CompilerArtifactPreparation.prepare(
        {
          ...supplied,
          repository,
          root: TestProject.tmpdir("artifact-preparation-route-"),
        },
        {
          directories: ["packages/compiler", "packages/plugin"],
          pack: async (_repository, output) => {
            packed.push("whole toolchain");
            return [
              { name: "standalone", archive: path.join(output, "all.tgz") },
            ];
          },
          packPackage: async (_repository, directory, archive) => {
            packed.push(directory);
            fs.writeFileSync(archive, "new " + directory);
          },
        },
      ),
  };
}
