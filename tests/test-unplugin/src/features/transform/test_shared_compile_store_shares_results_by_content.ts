import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the shared compile store shares a result of any size, keeps what a
 * live session uses, writes only changed module payloads, and returns within
 * its budgets once the sessions end.
 *
 * A publication was one JSON document refused above 256 MiB, and pruning kept
 * 32 publications and 256 MiB without asking whether a live session still
 * needed them, so every worker compiled a large project, and a workspace of
 * many projects evicted results its workers still requested
 * (samchon/ttsc#2143).
 *
 * 1. Under injected budgets of two publications and 4 KiB, have three concurrent
 *    workers ask for one project state whose module is 8 KiB: require one
 *    compile and the same text for the two adopters.
 * 2. Compile four more projects and ask for each again: require four compiles.
 * 3. Publish a second state that changes one of two modules: require one new
 *    payload and one use marker for the identity, whose earlier state the
 *    budgets then prune.
 * 4. Corrupt one payload: require a compile instead of an adoption. Corrupt a
 *    shared one and publish a state naming it: require it left unread, then
 *    replaced once an adopter refuses it.
 * 5. End the session and publish once more: require the store within its budgets,
 *    every kept manifest adoptable, and an unchanged state adopted without a
 *    compile.
 * 6. Leave two payloads no manifest names, one touched just now: require only the
 *    untouched one removed by the next prune.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production claimSharedCompile publish and adopt over one real store; compiles are counted where a claim returns the compile kind, and the store is measured on disk.
 * @evidence contracts/testing.md#independent-expectations The authored module sizes exceed the injected byte budget; the counts follow from which states were published; the adopted texts are the authored ones.
 * @evidence contracts/testing.md#distinguishing-cases A result over the budget against the old refusal, live against ended sessions, a changed against an unchanged module, an intact against an altered payload, a publication against an adoption of an altered payload, and a recently touched against an untouched unnamed payload.
 * @evidence contracts/testing.md#execution-ownership In-process claims over a TestProject store; one exited Node child supplies a gone process id for the ended session.
 */
export async function test_shared_compile_store_shares_results_by_content(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-unplugin-shared-content-");
  const limits = { publications: 2, bytes: 4096 };
  const publication = (
    typescript: Record<string, string>,
  ): TtscSharedCompilePublication => ({
    externalInputHashes: {},
    externalInputRealpaths: {},
    result: { type: "success", typescript },
    scratchDirectory: path.resolve("/scratch"),
  });
  const large = `export const large = "${"x".repeat(8192)}";\n`;
  let compiles = 0;
  const worker = async (
    identity: string,
    state: string,
    value: TtscSharedCompilePublication,
  ): Promise<Record<string, string>> => {
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: true,
      environment: {},
      limits,
    });
    assert.ok(claim);
    if (claim.kind === "adopt") {
      assert.ok(claim.publication.result.type === "success");
      return claim.publication.result.typescript;
    }
    try {
      compiles++;
      await claim.publish(value);
      assert.ok(value.result.type === "success");
      return value.result.typescript;
    } finally {
      claim.release();
    }
  };
  const id = (digit: string) => digit.repeat(32);
  const files = (directory: string) =>
    fs.existsSync(directory) ? fs.readdirSync(directory) : [];
  const manifests = () => files(store).filter((name) => name.endsWith(".json"));
  const payloads = () => files(path.join(store, "payloads"));

  // 1. One compile of a result over the byte budget.
  const answers = await Promise.all(
    [0, 1, 2].map(() =>
      worker(id("a"), id("1"), publication({ "large.ts": large })),
    ),
  );
  assert.equal(compiles, 1, "three workers compile a large state once");
  for (const answer of answers) assert.equal(answer["large.ts"], large);

  // 2. More projects than the count budget, each compiled once.
  for (const round of [0, 1])
    for (const digit of ["b", "c", "d", "e"])
      await worker(
        id(digit),
        id("1"),
        publication({ "main.ts": `export const ${digit} = ${round};\n` }),
      );
  assert.equal(compiles, 5, "a live session's results are not evicted");

  // 3. An edit stores only the module it changed.
  const before = { manifests: manifests().length, payloads: payloads().length };
  await worker(
    id("f"),
    id("1"),
    publication({
      "a.ts": "export const a = 1;\n",
      "b.ts": "export const b = 1;\n",
    }),
  );
  const first = { manifests: manifests().length, payloads: payloads().length };
  assert.deepEqual(first, {
    manifests: before.manifests + 1,
    payloads: before.payloads + 2,
  });
  const stored = new Set(payloads());
  await worker(
    id("f"),
    id("2"),
    publication({
      "a.ts": "export const a = 2;\n",
      "b.ts": "export const b = 1;\n",
    }),
  );
  assert.equal(
    payloads().filter((name) => !stored.has(name)).length,
    1,
    "one edit writes one payload",
  );
  assert.ok(manifests().includes(`${id("f")}-${id("2")}.json`));
  assert.deepEqual(
    files(path.join(store, "uses")).filter((name) => name.startsWith(id("f"))),
    [`${id("f")}-${id("2")}.${process.pid}`],
    "a process keeps one live state per identity",
  );
  assert.equal(
    manifests().includes(`${id("f")}-${id("1")}.json`),
    false,
    "the state it left is pruned within the budgets",
  );

  // 4. An altered payload is compiled again.
  const manifest = JSON.parse(
    fs.readFileSync(path.join(store, `${id("f")}-${id("2")}.json`), "utf8"),
  );
  fs.writeFileSync(
    path.join(store, "payloads", manifest.result.typescript["a.ts"]),
    "export const a = 3;\n",
  );
  await worker(
    id("f"),
    id("2"),
    publication({
      "a.ts": "export const a = 2;\n",
      "b.ts": "export const b = 1;\n",
    }),
  );
  assert.equal(compiles, 8, "an altered payload is not adopted");
  const shared = path.join(
    store,
    "payloads",
    manifest.result.typescript["b.ts"],
  );
  fs.writeFileSync(shared, "export const b = 9;\n");
  const third = publication({
    "a.ts": "export const a = 4;\n",
    "b.ts": "export const b = 1;\n",
  });
  await worker(id("f"), id("3"), third);
  assert.equal(compiles, 9);
  assert.equal(
    fs.readFileSync(shared, "utf8"),
    "export const b = 9;\n",
    "publishing does not read a stored payload",
  );
  await worker(id("f"), id("3"), third);
  assert.equal(compiles, 10, "an adopter refuses the altered payload");
  assert.equal(fs.readFileSync(shared, "utf8"), "export const b = 1;\n");

  // 5. The session ends; the next publication brings the store within budget.
  const exited = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(exited.status, 0);
  const uses = path.join(store, "uses");
  for (const marker of files(uses))
    fs.renameSync(
      path.join(uses, marker),
      path.join(uses, marker.replace(/\.\d+$/, `.${exited.pid}`)),
    );
  await worker(id("9"), id("1"), publication({ "z.ts": "export {};\n" }));
  const kept = manifests().filter(
    (name) => name !== `${id("9")}-${id("1")}.json`,
  );
  assert.ok(kept.length <= limits.publications, `${kept.length} kept`);
  const bytes = [
    ...manifests().map((name) => path.join(store, name)),
    ...payloads().map((name) => path.join(store, "payloads", name)),
  ].reduce((sum, file) => sum + fs.statSync(file).size, 0);
  assert.ok(bytes <= limits.bytes, `${bytes} bytes kept`);
  assert.ok(
    !payloads().some((name) => name.length !== 64),
    "no partial payload",
  );
  const compiled = compiles;
  for (const name of manifests()) {
    const [identity, state] = name.slice(0, -".json".length).split("-");
    await worker(identity!, state!, publication({}));
  }
  assert.equal(compiles, compiled, "every kept result is adopted unchanged");

  // 6. A payload a writer touched since the prune began is kept; a time
  // ahead of the prune stands for a writer touching it while the prune runs.
  const touched = path.join(store, "payloads", "1".repeat(64));
  const untouched = path.join(store, "payloads", "2".repeat(64));
  fs.writeFileSync(touched, "touched");
  fs.writeFileSync(untouched, "untouched");
  const ahead = new Date(Date.now() + 60_000);
  fs.utimesSync(touched, ahead, ahead);
  await worker(id("8"), id("1"), publication({ "y.ts": "export {};\n" }));
  assert.equal(fs.existsSync(touched), true, "a touched payload is kept");
  assert.equal(fs.existsSync(untouched), false, "an untouched one is removed");
}
