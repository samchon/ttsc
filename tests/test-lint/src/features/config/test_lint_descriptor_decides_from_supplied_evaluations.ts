import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies every decision the descriptor factory takes on the answers of a
 * config evaluation: what it asks for, keeps, reuses, publishes and refuses.
 *
 * Each evaluation is a process, so an unchanged project must ask for none, and
 * a project that changed must not be answered by an old one. The native host
 * reads the record of a typed config that the factory leaves for it.
 *
 * 1. Load a config over an old-version cache entry. Require one evaluation, its
 *    contributors, and its watched files as host inputs with their digests.
 * 2. Load again unchanged, also from other packages, then after an edit, after a
 *    contributor's directory is gone, and with the cache off. Save the config
 *    while it is evaluated, once and without an end. Record one path twice,
 *    with a proof and without one.
 * 3. Answer with a request for a typed base. Require its evaluation under its own
 *    chain, the native record of the base alone, and one record of a directory
 *    both evaluations read.
 * 4. Withhold the directory marker for raw files and require the exact refusal for
 *    each malformed answer, with the files whose repair can end it.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the factory's validation, merge, cache and freshness checks over real files and counts the evaluations it asks for.
 * @evidence contracts/testing.md#independent-expectations SHA-256 of the authored bytes proves the inputs. The documented version, kind, path and content key locates a cache record, and literal messages define each refusal.
 * @evidence contracts/testing.md#distinguishing-cases A current, an edited, an outdated and a disabled cache are separate. One save during an evaluation contrasts with endless ones, a typed base with a JSON root, and two spellings of one Go name with one. Both discovery paths withhold the file digest reserved for directories even after a save in the evaluator. A separate dependency exercises the same rule.
 * @evidence contracts/testing.md#execution-ownership The evaluator is a supplied function, so the case starts no process. What a real evaluation answers belongs to test_lint_config_evaluation_follows_bases_and_contributors.
 */
export function test_lint_descriptor_decides_from_supplied_evaluations(): void {
  const root = LintConfigCase.tree({
    "tsconfig.json": "{}\n",
    "lint.config.json": '{"extends":"./base.ts"}',
    "base.ts": "export default {};\n",
    "helper.cjs": "// v1\n",
    "first/entry.txt": "",
    "second/entry.txt": "",
    "listed/a.txt": "",
    "listed/sub/entry.txt": "",
  });
  const config = path.join(root, "lint.config.json");
  const base = path.join(root, "base.ts");
  const helper = path.join(root, "helper.cjs");
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  const listed = path.join(root, "listed");
  const linked = path.join(listed, "link");
  fs.symlinkSync(first, linked, "junction");
  const cachePath = (version: string, kind: string, file: string): string =>
    path.join(
      os.tmpdir(),
      "ttsc-lint-config-cache",
      `${createHash("sha256")
        .update([version, kind, file, ""].join("\0"))
        .update(fs.readFileSync(file))
        .digest("hex")}.json`,
    );
  const asked: (readonly string[])[] = [];
  const load = (
    answer: (file: string) => unknown,
    cached: boolean = true,
    project: string = root,
  ): ReturnType<typeof describeLintPlugin> => {
    asked.length = 0;
    return describeLintPlugin(LintConfigCase.context(config, project), {
      cached,
      evaluate: (file, chain) => {
        assert.equal(chain.at(-1), file);
        asked.push(chain);
        return answer(file) as LintConfigCase.Result;
      },
    });
  };
  const answer = (source: string, ...files: string[]) => ({
    dependencies: [config, helper, ...files].map(LintConfigCase.fileRecord),
    entries: [{ namespace: "demo", source }],
    environment: { reads: [] },
  });
  const demo = (source: string) => [{ name: "demo", source }];
  const unexpected = () => assert.fail("an unneeded evaluation");
  const failures = new TestFailureLedger();

  failures.row("the first load", () => {
    // An entry of another version is never read.
    const outdated = cachePath("v9", "plugins", config);
    fs.mkdirSync(path.dirname(outdated), { recursive: true });
    fs.writeFileSync(outdated, JSON.stringify(answer(second)));
    const initial = load(() => ({
      ...answer(first),
      dependencies: [
        ...answer(first).dependencies,
        { ...LintConfigCase.fileRecord(base), scope: "cache" },
        {
          digest: LintConfigCase.sha256("listing"),
          entries: {
            "level.js": LintConfigCase.sha256("missing\0"),
          },
          identityStable: true,
          kind: "directory",
          path: root,
          realpath: root,
          scope: "watch",
        },
      ],
    }));
    const probed = path.join(root, "level.js");
    assert.deepEqual(asked, [[config]]);
    assert.deepEqual(initial.contributors, demo(first));
    assert.deepEqual(
      [...initial.hostInputs!].sort(),
      [config, helper, probed].sort(),
    );
    assert.deepEqual(initial.hostInputHashes, {
      [config]: LintConfigCase.sha256(fs.readFileSync(config)),
      [helper]: LintConfigCase.sha256(fs.readFileSync(helper)),
      [probed]: null,
    });

    // Reuse, and what ends it.
    for (const project of [root, first, second])
      assert.deepEqual(
        load(unexpected, true, project).contributors,
        demo(first),
        "packages that share a config share its evaluation",
      );
    load(() => answer(second), false);
    assert.equal(asked.length, 1, "a disabled cache supplied an answer");
    assert.deepEqual(load(unexpected).contributors, demo(first));
    fs.writeFileSync(probed, "");
    assert.deepEqual(load(() => answer(second)).contributors, demo(second));
    assert.equal(asked.length, 1, "a created candidate was no input");
  });

  failures.row("an edited helper", () => {
    load(() => answer(second));
    fs.writeFileSync(helper, "// v2\n");
    load(() => answer(second));
    assert.equal(asked.length, 1, "an edited helper was no input");
  });

  failures.row("a missing contributor", () => {
    load(() => answer(second));
    fs.renameSync(second, `${second}-moved`);
    try {
      load(() => answer(first));
      assert.equal(asked.length, 1, "a missing contributor was reused");
    } finally {
      fs.renameSync(`${second}-moved`, second);
    }
  });

  // A record of this version that says less, or something else, is a miss.
  failures.row("a record of this version", () => {
    load(() => answer(first));
    const current = cachePath("v16", "plugins", config);
    const kept = fs.readFileSync(current, "utf8");
    load(unexpected);
    const { dependencies, entries, environment } = JSON.parse(kept);
    const edited = (edit: object): string =>
      JSON.stringify({ dependencies, entries, environment, ...edit });
    fs.writeFileSync(current, edited({}));
    load(unexpected);
    for (const [name, text] of [
      ["truncated", kept.slice(0, -1)],
      ["empty", ""],
      ["null", "null"],
      ["no proof at all", edited({ dependencies: undefined })],
      ["no entries", edited({ entries: undefined })],
      ["no proof", edited({ dependencies: [] })],
      [
        "a malformed proof",
        edited({ dependencies: [{ ...dependencies[0], digest: "abc" }] }),
      ],
      ["entries of another shape", edited({ entries: { 0: entries[0] } })],
      [
        "a base request as an entry",
        edited({ entries: [{ configFile: base }] }),
      ],
      ["no environment", edited({ environment: undefined })],
      [
        "an environment without an answer",
        edited({ environment: { reads: [] } }),
      ],
      [
        "an environment without a question",
        edited({ environment: { digest: environment.digest } }),
      ],
    ] as const)
      failures.row(`a kept record: ${name}`, () => {
        fs.writeFileSync(current, text);
        const { contributors } = load(() => answer(first));
        assert.deepEqual(contributors, demo(first));
        assert.equal(asked.length, 1);
      });
  });

  // A save during the evaluation.
  let saves = 0;
  const saving = (limit: number) => () => {
    const result = answer(first);
    if (saves++ < limit) fs.writeFileSync(helper, `// save ${saves}\n`);
    return result;
  };
  failures.row("one save during the evaluation", () => {
    fs.writeFileSync(helper, "// v3\n");
    load(saving(1));
    assert.equal(asked.length, 2, "a stale evaluation was accepted");
    load(unexpected);
  });
  failures.row("saves without an end", () => {
    fs.writeFileSync(helper, "// v4\n");
    saves = 0;
    const unsettled = load(saving(Infinity));
    assert.equal(asked.length, 3, "the attempts are bounded");
    assert.deepEqual(unsettled.contributors, demo(first));
    load(() => answer(first));
    assert.equal(asked.length, 1, "an unsettled evaluation was kept");
  });

  // An answer that no process could hold still proves nothing.
  failures.row("a record that did not hold still", () => {
    fs.writeFileSync(helper, "// v5\n");
    const unproven = load(() => ({
      ...answer(first),
      dependencies: [
        LintConfigCase.fileRecord(config),
        { ...LintConfigCase.fileRecord(helper), identityStable: false },
      ],
    }));
    assert.ok(unproven.hostInputs!.includes(helper));
    assert.equal(helper in unproven.hostInputHashes!, false);
    assert.equal(helper in unproven.hostInputRealpaths!, false);
  });

  failures.row("a dependency that holds the directory marker", () => {
    fs.writeFileSync(helper, "ttsc:host-input:directory\0");
    const marker = load(() => answer(first), false);
    assert.ok(marker.hostInputs!.includes(helper));
    assert.equal(marker.hostInputRealpaths?.[helper], helper);
    assert.equal(
      Object.hasOwn(marker.hostInputHashes!, helper),
      false,
      "lint published the directory marker for a file",
    );
  });
  fs.writeFileSync(helper, "// v5\n");

  // A later evaluator read cannot replace a withheld discovery proof.
  for (const explicit of [true, false])
    failures.row(
      `${explicit ? "a named" : "a discovered"} config that holds the marker`,
      () => {
        fs.writeFileSync(config, "ttsc:host-input:directory\0");
        const context = LintConfigCase.context(config);
        const plugin = explicit ? context.plugin : { transform: "@ttsc/lint" };
        const input = { ...context, plugin };
        const observed = describeLintPlugin(input, {
          cached: false,
          evaluate: () => {
            fs.writeFileSync(config, '{"extends":"./base.ts"}');
            return answer(first);
          },
        });
        assert.ok(observed.hostInputs!.includes(config));
        assert.equal(observed.hostInputRealpaths?.[config], config);
        assert.equal(Object.hasOwn(observed.hostInputHashes!, config), false);
      },
    );

  // A path keeps no proof when one of two records of it proves nothing, in
  // either order, nor when its recorded state is gone.
  const helperFile = LintConfigCase.fileRecord(helper);
  const helperEntry = {
    ...helperFile,
    digest: LintConfigCase.sha256("file\0"),
    kind: "entry",
  } as const;
  const vanished = {
    digest: LintConfigCase.sha256("listing"),
    entries: { "helper.cjs": LintConfigCase.sha256("missing\0") },
    identityStable: true,
    kind: "directory",
    path: root,
    realpath: root,
    scope: "watch",
  } as const;
  for (const [name, records] of [
    ["file, entry", [{ ...helperFile, identityStable: false }, helperEntry]],
    ["entry, file", [{ ...helperEntry, identityStable: false }, helperFile]],
    ["file alone", [helperFile, { ...helperEntry, identityStable: false }]],
    ["entry alone", [helperEntry, { ...helperFile, identityStable: false }]],
    ["a created name", [vanished]],
  ] as const)
    failures.row(`a path without proof: ${name}`, () => {
      const { hostInputHashes, hostInputRealpaths, hostInputs } = load(
        () => ({
          ...answer(first),
          dependencies: [LintConfigCase.fileRecord(config), ...records],
        }),
        false,
      );
      assert.ok(hostInputs!.includes(helper));
      assert.equal(helper in hostInputHashes!, false);
      assert.equal(helper in hostInputRealpaths!, false);
    });

  // A typed base is evaluated by itself, and answers the native host too.
  const typedAnswer = (file: string) =>
    file === config
      ? {
          dependencies: [LintConfigCase.fileRecord(config)],
          entries: [
            { configFile: base, chain: [config, base] },
            { namespace: "own", source: second },
          ],
          environment: { reads: [] },
          value: { extends: "./base.ts" },
        }
      : {
          dependencies: [LintConfigCase.fileRecord(base)],
          entries: [{ namespace: "typed", source: first }],
          environment: { reads: [] },
          value: { rules: { "no-var": "error" } },
        };
  failures.row("a typed base", () => {
    fs.writeFileSync(config, '{"extends":"./base.ts","rules":{}}');
    load(typedAnswer, false);
    const native = cachePath("v16", "config-graph", base);
    assert.equal(fs.existsSync(native), false, "a disabled cache was written");
    const typed = load(typedAnswer);
    assert.deepEqual(asked, [[config], [config, base]]);
    assert.deepEqual(typed.contributors, [
      { name: "typed", source: first },
      { name: "own", source: second },
    ]);
    assert.ok(typed.hostInputs!.includes(base));
    assert.deepEqual(JSON.parse(fs.readFileSync(native, "utf8")), {
      value: { rules: { "no-var": "error" } },
      dependencies: [LintConfigCase.fileRecord(base)],
      dependenciesTracked: true,
      // Nothing was asked, so the answer is the digest of no byte.
      environment: { reads: [], digest: LintConfigCase.sha256("") },
    });
    assert.equal(
      fs.existsSync(cachePath("v16", "config-graph", config)),
      false,
      "the native host reads a JSON config itself",
    );
    assert.deepEqual(load(unexpected).contributors, typed.contributors);
    fs.writeFileSync(base, "export default {}; // v2\n");
    load(typedAnswer);
    assert.equal(asked.length, 2, "an edited base was no input");
  });

  // Both evaluations can read one directory. Names add up, and a whole listing
  // decides for both.
  const listing = {
    digest: LintConfigCase.sha256(
      [
        "a.txt\0file\0",
        `link\0symlink\0${fs.readlinkSync(linked)}`,
        "sub\0directory\0",
      ].join("\0"),
    ),
    identityStable: true,
    kind: "directory",
    path: listed,
    realpath: listed,
    scope: "watch",
  } as LintConfigCase.Dependency;
  const missing = LintConfigCase.sha256("missing\0");
  const named = (
    name: string,
    edit: Partial<LintConfigCase.Dependency> = {},
  ): LintConfigCase.Dependency => ({
    ...listing,
    entries: { [name]: missing },
    ...edit,
  });
  const sharing =
    (outer: LintConfigCase.Dependency, inner: LintConfigCase.Dependency) =>
    (file: string) => {
      const result = typedAnswer(file);
      result.dependencies.push(file === config ? outer : inner);
      return result;
    };
  const elsewhere = LintConfigCase.sha256("another listing");
  const cached = { digest: elsewhere, scope: "cache" } as const;
  for (const [title, outer, inner, inputs, reads] of [
    [
      "two names, the first for the cache",
      named("1.js", cached),
      named("2.js"),
      true,
      ["1.js", "2.js"],
    ],
    [
      "two names, the second for the cache",
      named("1.js"),
      named("2.js", cached),
      true,
      ["1.js", "2.js"],
    ],
    [
      "a listing and a name",
      listing,
      named("1.js"),
      false,
      ["other.txt", "1.js"],
    ],
    [
      "a name and a listing",
      named("1.js"),
      listing,
      false,
      ["other.txt", "1.js"],
    ],
  ] as [
    string,
    LintConfigCase.Dependency,
    LintConfigCase.Dependency,
    boolean,
    string[],
  ][])
    failures.row(`one directory read twice: ${title}`, () => {
      fs.writeFileSync(config, `{"extends":"./base.ts","name":"${title}"}`);
      const merged = load(sharing(outer, inner));
      assert.equal(asked.length, 2);
      load(unexpected);
      for (const name of reads) {
        const file = path.join(listed, name);
        if (inputs) assert.ok(merged.hostInputs!.includes(file), name);
        fs.writeFileSync(file, "");
        try {
          load(sharing(outer, inner));
          assert.notEqual(asked.length, 0, `a created ${name}`);
        } finally {
          fs.rmSync(file);
        }
        load(unexpected);
      }
    });
  // A path that one evaluation could not hold proves nothing for both.
  const loose = { ...LintConfigCase.fileRecord(helper), identityStable: false };
  const held = LintConfigCase.fileRecord(helper);
  for (const [name, outer, inner] of [
    ["held by the base", loose, held],
    ["held by the config", held, loose],
  ] as const)
    failures.row(`one file read twice: ${name}`, () => {
      fs.writeFileSync(config, `{"extends":"./base.ts","name":"${name}"}`);
      for (const again of ["first", "again"]) {
        const { hostInputHashes } = load(sharing(outer, inner));
        assert.notEqual(asked.length, 0, `${again}: an unproven answer stood`);
        assert.equal(helper in hostInputHashes!, false, again);
      }
    });
  for (const [name, outer, inner] of [
    [
      "a name in two states",
      named("1.js"),
      named("1.js", { entries: { "1.js": LintConfigCase.sha256("file\0") } }),
    ],
    [
      "a listing and a name of another",
      listing,
      named("1.js", { digest: elsewhere }),
    ],
    [
      "a name of another listing and a listing",
      named("1.js", { digest: elsewhere }),
      listing,
    ],
    [
      "two names under two targets",
      named("1.js"),
      named("2.js", { realpath: root }),
    ],
  ] as const)
    failures.row(`one directory changed between: ${name}`, () =>
      assert.throws(
        () => load(sharing(outer, inner), false),
        /config dependency changed between base evaluations: .*listed$/,
      ),
    );

  // Refusals. The cache is off, so none is answered by an earlier load.
  const proof = [LintConfigCase.fileRecord(config)];
  const refused = (edit: object) => ({
    dependencies: [{ ...proof[0], ...edit }],
    entries: [],
  });
  const entry = (value: unknown) => ({ dependencies: proof, entries: [value] });
  const request = (chain: unknown, configFile: unknown = base) =>
    entry({ configFile, chain });
  const plugins = (...namespaces: string[]) => ({
    dependencies: proof,
    entries: namespaces.map((namespace) => ({ namespace, source: first })),
  });
  const malformedProof = /returned malformed dependency fingerprints/;
  const malformedBase = /returned a malformed base-config request/;
  for (const [name, value, reason] of [
    ["no entries", { dependencies: proof }, /omitted its plugin-entry array/],
    [
      "entries of another shape",
      { dependencies: proof, entries: {} },
      /omitted its plugin-entry array/,
    ],
    ["a null entry", entry(null), /malformed plugin entry/],
    [
      "an entry without a name",
      entry({ source: first }),
      /malformed plugin entry/,
    ],
    ["an uppercase namespace", plugins("Demo"), /namespace "Demo" must match/],
    [
      "an entry without a source",
      entry({ namespace: "demo" }),
      /did not expose a "source" string/,
    ],
    [
      "a relative source",
      entry({ namespace: "demo", source: "first" }),
      /"source" must be absolute; got "first"/,
    ],
    [
      "a missing source",
      entry({ namespace: "demo", source: path.join(root, "gone") }),
      /must be an existing directory/,
    ],
    [
      "a file as source",
      entry({ namespace: "demo", source: helper }),
      /must be an existing directory/,
    ],
    [
      "one Go name twice",
      // The names are compared once the whole evaluation was accepted.
      { ...plugins("a-b", "a_b"), environment: { reads: [] } },
      /contributor namespaces collide after Go normalization: "a-b", "a_b" all normalize to "a_b"/,
    ],
    ["a relative base", request([config, "base.ts"], "base.ts"), malformedBase],
    ["a base without a chain", request(undefined), malformedBase],
    ["a chain that does not grow", request([config]), malformedBase],
    ["a chain of another config", request([helper, base]), malformedBase],
    ["a chain that ends elsewhere", request([config, helper]), malformedBase],
    [
      "a chain with a cycle",
      request([config, base, config, base]),
      malformedBase,
    ],
    [
      "a chain beyond the limit",
      request([
        config,
        ...Array.from({ length: 31 }, (_, i) => path.join(root, `${i}`)),
        base,
      ]),
      malformedBase,
    ],
    ["no proof", { entries: [] }, malformedProof],
    ["an empty proof", { dependencies: [], entries: [] }, malformedProof],
    ["a relative path", refused({ path: "lint.config.json" }), malformedProof],
    [
      "a relative target",
      refused({ realpath: "lint.config.json" }),
      malformedProof,
    ],
    ["a short digest", refused({ digest: "abc" }), malformedProof],
    ["an unknown kind", refused({ kind: "socket" }), malformedProof],
    ["an unknown scope", refused({ scope: "all" }), malformedProof],
    [
      "an unstated identity",
      refused({ identityStable: undefined }),
      malformedProof,
    ],
    ["names of a file", refused({ entries: {} }), malformedProof],
    ...["../up", "", ".", ".."].map((name): [string, unknown, RegExp] => [
      `${JSON.stringify(name)} as a name`,
      refused({
        kind: "directory",
        entries: { [name]: LintConfigCase.sha256("") },
      }),
      malformedProof,
    ]),
    ...[
      { digest: LintConfigCase.sha256("") },
      { realpath: root },
      { realpath: null },
      { scope: "cache" },
      { identityStable: false },
    ].map((edit): [string, unknown, RegExp] => [
      `two records of one file, one with ${JSON.stringify(edit)}`,
      { dependencies: [proof[0], { ...proof[0], ...edit }], entries: [] },
      malformedProof,
    ]),
    ...[
      undefined,
      null,
      {},
      { reads: "CI" },
      { reads: [""] },
      { reads: [1] },
      { reads: [], listing: null },
      { reads: [], listing: { values: true } },
      { reads: [], listing: { unlisted: "^_$" } },
      { reads: [], listing: { unlisted: "", values: true } },
      { reads: [], listing: { unlisted: "(", values: true } },
    ].map((environment): [string, unknown, RegExp] => [
      `the environment ${JSON.stringify(environment)}`,
      { dependencies: proof, entries: [], environment },
      /returned a malformed environment record/,
    ]),
  ] as [string, unknown, RegExp][])
    failures.row(`refused: ${name}`, () =>
      assert.throws(
        () => load(() => value, false),
        (error: Failure) => {
          assert.match(error.message, reason);
          assert.ok(error.message.includes(config));
          // A source that is missing can also come after the config.
          const [, source] =
            /existing directory: (.*)$/.exec(error.message) ?? [];
          assert.deepEqual(
            error.hostInputs?.sort(),
            [config, ...(source === undefined ? [] : [source])].sort(),
          );
          return true;
        },
      ),
    );

  // A refusal names what a repair may touch: the config, what an evaluation
  // read, and what the failed one names itself (samchon/ttsc#3903).
  const unread = path.join(root, "unread.ts");
  for (const [name, evaluate, reason, inputs] of [
    [
      "an entry made by the helper",
      () => ({
        dependencies: [
          ...proof,
          LintConfigCase.fileRecord(helper),
          { ...LintConfigCase.fileRecord(base), scope: "cache" },
          named("level.js"),
        ],
        entries: [{ namespace: "Demo", source: first }],
      }),
      /namespace "Demo" must match/,
      [config, helper, path.join(listed, "level.js")],
    ],
    [
      "a base that fails after its config",
      (file: string) => {
        if (file === config) return typedAnswer(file);
        throw Object.assign(new Error("not ready"), { hostInputs: [unread] });
      },
      /^not ready$/,
      [config, unread],
    ],
    [
      "a base that fails without a word on its inputs",
      (file: string) => {
        if (file === config) return typedAnswer(file);
        throw new Error("no interpreter");
      },
      /^no interpreter$/,
      [config],
    ],
    [
      "a base that read another config",
      (file: string) => {
        const result = typedAnswer(file);
        if (file === base)
          result.dependencies.push({
            ...LintConfigCase.fileRecord(config),
            digest: LintConfigCase.sha256("another"),
          });
        return result;
      },
      /config dependency changed between base evaluations: .*lint\.config\.json$/,
      [base, config],
    ],
  ] as [string, (file: string) => unknown, RegExp, string[]][])
    failures.row(`the files of a repair: ${name}`, () =>
      assert.throws(
        () => load(evaluate, false),
        (error: Failure) => {
          assert.match(error.message, reason);
          assert.deepEqual(error.hostInputs?.sort(), inputs.sort());
          return true;
        },
      ),
    );
  failures.throwIfFailed("the descriptor factory decided otherwise");
}

/** What the launcher adds to the files of a watch when the factory throws. */
type Failure = Error & { hostInputs?: string[] };
