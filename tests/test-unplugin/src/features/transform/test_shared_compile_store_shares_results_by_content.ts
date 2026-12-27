import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the shared compile store shares a result of any size, keeps what a
 * live session uses, does work only for changed and delivered modules, and
 * returns within its budgets once the sessions end.
 *
 * A publication was one JSON document refused above 256 MiB, and pruning kept
 * 32 publications and 256 MiB without asking whether a live session still
 * needed them, so every worker compiled a large project, and a workspace of
 * many projects evicted results its workers still requested
 * (samchon/ttsc#2143). Each edit also touched and measured every stored module,
 * and each adopter read all of them (samchon/ttsc#2313).
 *
 * 1. Share an oversized result and keep live projects beyond both budgets.
 * 2. Change one module, then corrupt a payload and verify recovery.
 * 3. End the session and verify budgets and adoption of retained results. Then
 *    race a publication against a prune in both orders.
 * 4. Edit one of 2 and one of 40 modules. Count ownership and publication
 *    writes separately and require the same operations at both sizes.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production claimSharedCompile publish and adopt over one real store; compiles are counted where a claim returns the compile kind, and the store is measured on disk.
 * @evidence contracts/testing.md#independent-expectations The authored module sizes exceed the byte budget. Each edit claims one owner exclusively and writes one changed text, its map and a manifest. The adopted texts must match the published state.
 * @evidence contracts/testing.md#distinguishing-cases A result over the budget against the old refusal, live against ended sessions, a changed against an unchanged module, an intact against an altered payload, a publication against an adoption of an altered payload, a payload named or removed during the race against an orphan, a small against a large project, and an intact delivered module beside an altered one.
 * @evidence contracts/testing.md#execution-ownership In-process claims over a TestProject store; an id above every system's limit names the ended session. No process runs.
 */
export async function test_shared_compile_store_shares_results_by_content(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-unplugin-shared-content-");
  const limits = { publications: 2, bytes: 4096 };
  const publication = (
    typescript: Record<string, string>,
  ): TtscSharedCompilePublication => ({
    programGeneration: "host-1",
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
      pause: () => new Promise((resolve) => setImmediate(resolve)),
    });
    assert.ok(claim);
    if (claim.kind === "adopt") {
      assert.equal(claim.publication.programGeneration, "host-1");
      assert.ok(claim.publication.result.type === "success");
      try {
        // A delivery reads its modules; this one reads them all.
        return { ...claim.publication.result.typescript };
      } catch (error) {
        if (!(error instanceof TtscSharedPayloadError)) throw error;
        return worker(identity, state, value);
      }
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

  // More projects than the count budget, each compiled once.
  for (const round of [0, 1])
    for (const digit of ["b", "c", "d", "e"])
      await worker(
        id(digit),
        id("1"),
        publication({ "main.ts": `export const ${digit} = ${round};\n` }),
      );
  assert.equal(compiles, 5, "a live session's results are not evicted");

  // 2. An edit stores only the module it changed.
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
  const uses = path.join(store, "uses");
  const markers = files(uses).filter((name) => name.startsWith(id("f")));
  assert.equal(markers.length, 1, "one live state per module and identity");
  const [published, owner, ...extra] = markers[0]!.split(".");
  assert.equal(published, `${id("f")}-${id("2")}`);
  assert.equal(extra.length, 0);
  assert.equal(owner?.split("_").at(-1), ProcessOwner.name());
  assert.equal(fs.readFileSync(path.join(uses, markers[0]!), "utf8"), "");
  assert.ok(
    manifests().includes(`${id("f")}-${id("1")}.json`),
    "the earlier state fits the history budget despite the large live result",
  );

  // An altered payload is compiled again.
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

  // 3. The session ends; the next publication brings the store within budget.
  // No system gives out an id this large, so its process is gone.
  const dead = 0x7fffffff;
  for (const marker of files(uses))
    fs.renameSync(
      path.join(uses, marker),
      path.join(uses, marker.replace(/\.[^.]+$/, `.${dead}`)),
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

  // Another process publishes while the prune moves two unnamed payloads
  // aside, and another prune removes a payload of the manifest renamed here.
  const text = 'export const kind = "named meanwhile";\n';
  const named = sha256(text);
  const orphan = "2".repeat(64);
  fs.writeFileSync(path.join(store, "payloads", named), text);
  fs.writeFileSync(path.join(store, "payloads", orphan), "orphan");
  const own = 'export const kind = "removed meanwhile";\n';
  const raced = path.join(store, `${id("8")}-${id("1")}.json`);
  const io = intercept(async (method, args, call) => {
    const answer = await call();
    if (method === "rename" && args[1] === raced)
      fs.rmSync(path.join(store, "payloads", sha256(own)));
    if (method === "rename" && path.basename(String(args[0])) === named) {
      const other = JSON.parse(fs.readFileSync(raced, "utf8"));
      other.result.typescript = { "o.ts": named };
      fs.writeFileSync(
        path.join(store, `${id("7")}-${id("1")}.json`),
        JSON.stringify(other),
      );
    }
    return answer;
  });
  const claim = await claimSharedCompile(store, id("8"), id("1"), {
    adopt: false,
    limits,
    io,
  });
  assert.ok(claim?.kind === "compile");
  try {
    await claim.publish(publication({ "y.ts": own }));
  } finally {
    claim.release();
  }
  assert.ok(payloads().includes(named), "a payload named meanwhile goes back");
  assert.ok(payloads().includes(sha256(own)), "a removed one is written again");
  assert.equal(payloads().includes(orphan), false, "an orphan is removed");

  // 4. The operations of one edit are the same for any project size.
  const small = await editOneModule(2);
  const large40 = await editOneModule(40);
  assert.deepEqual(large40, small);
  assert.deepEqual(small.adopt, ["readFile", "readdir"]);
  assert.deepEqual(
    small.publish.filter((name) => name.startsWith("owner:")),
    ["owner:wx"],
    "each edit creates one exclusive owner",
  );
  assert.equal(
    small.publish.filter((name) => name === "writeFile").length,
    3,
    "one text, its map and the manifest",
  );
}

/**
 * Publish a project of `modules` modules, publish it again with one module
 * edited, adopt that, and return the store operations of the last two. Every
 * text is a lazy read, as the output spill leaves them.
 */
async function editOneModule(
  modules: number,
): Promise<{ publish: string[]; adopt: string[] }> {
  const store = TestProject.tmpdir("ttsc-unplugin-shared-edit-");
  const calls: string[] = [];
  const io = intercept((method, args, call) => {
    if (method === "writeFile" && path.basename(String(args[0])) === "owner") {
      const options = args[2] as { flag?: string } | undefined;
      calls.push("owner:" + options?.flag);
    } else calls.push(method);
    return call();
  });
  const claim = (state: string, adopt: boolean) =>
    claimSharedCompile(store, "a".repeat(32), state.repeat(32), {
      ...(adopt ? { adopt, environment: {} } : { adopt }),
      io,
    });
  const names = Array.from({ length: modules }, (_, index) => `m${index}.ts`);
  const text = (name: string, revision: number) =>
    `export const id = "${name}:${revision}";\n`;
  const map = (name: string, revision: number) => ({
    version: 3 as const,
    names: [],
    sources: [name],
    sourcesContent: [text(name, revision)],
    mappings: "AAAA",
  });
  const reads = new Map<string, number>();
  const typescript: Record<string, string> = {};
  const sourceMaps: Record<string, ReturnType<typeof map>> = {};
  const define = (name: string, revision: number) => {
    Object.defineProperty(typescript, name, {
      configurable: true,
      enumerable: true,
      get: () => {
        reads.set(name, (reads.get(name) ?? 0) + 1);
        return text(name, revision);
      },
    });
    Object.defineProperty(sourceMaps, name, {
      configurable: true,
      enumerable: true,
      get: () => map(name, revision),
    });
  };
  const publish = async (state: string) => {
    const owner = await claim(state, false);
    assert.ok(owner?.kind === "compile");
    try {
      await owner.publish({
        externalInputHashes: {},
        externalInputRealpaths: {},
        result: { type: "success", typescript, sourceMaps },
        scratchDirectory: path.resolve("/scratch"),
      });
    } finally {
      owner.release();
    }
  };
  for (const name of names) define(name, 0);
  await publish("1");
  // The second publication fills what a process remembers of its store.
  define("m0.ts", 1);
  await publish("2");
  define("m0.ts", 2);
  reads.clear();
  calls.length = 0;
  await publish("3");
  const published = calls.splice(0).sort();
  assert.deepEqual([...reads], [["m0.ts", 1]], "only the edited text is read");

  const adopted = await claim("3", true);
  assert.ok(adopted?.kind === "adopt");
  assert.ok(adopted.publication.result.type === "success");
  const adoption = calls.splice(0).sort();
  // A module is verified by itself: another one's altered text is not read.
  fs.writeFileSync(
    path.join(store, "payloads", sha256(text("m1.ts", 0))),
    "altered",
  );
  const result = adopted.publication.result;
  assert.equal(result.typescript["m0.ts"], text("m0.ts", 2));
  assert.deepEqual(result.sourceMaps?.["m0.ts"], map("m0.ts", 2));
  assert.throws(() => result.typescript["m1.ts"], TtscSharedPayloadError);
  assert.equal(
    claimedKind(await claim("3", true)),
    "compile",
    "the publication is not adopted again",
  );
  return { publish: published, adopt: adoption };
}

/** The kind of a claim, released when it holds the lock. */
function claimedKind(
  claim: Awaited<ReturnType<typeof claimSharedCompile>>,
): string | undefined {
  if (claim?.kind === "compile") claim.release();
  return claim?.kind;
}

/** Native filesystem operations, each passed through `around`. */
function intercept(
  around: (
    method: string,
    args: unknown[],
    call: () => Promise<unknown>,
  ) => Promise<unknown>,
): typeof fs.promises {
  return new Proxy(fs.promises, {
    get: (target, property) => {
      const member = Reflect.get(target, property);
      return typeof member === "function"
        ? (...args: unknown[]) =>
            around(String(property), args, () =>
              Reflect.apply(member, target, args),
            )
        : member;
    },
  });
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}
