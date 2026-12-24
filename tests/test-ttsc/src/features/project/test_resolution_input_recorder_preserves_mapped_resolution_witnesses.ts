import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { RESOLUTION_INPUT_RECORDER_PATH } from "../../../../../packages/ttsc/src/plugin/internal/load/RESOLUTION_INPUT_RECORDER_PATH";
import { createResolutionInputRecorder as openRecorder } from "../../../../../packages/ttsc/src/plugin/internal/load/createResolutionInputRecorder";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

type Recorder = openRecorder.Recorder;
type Observation = ReturnType<Recorder["finish"]>;

const native = createRequire(import.meta.url)(
  RESOLUTION_INPUT_RECORDER_PATH,
) as {
  createResolutionInputRecorder(options: {
    extensions: string[];
    now: () => bigint;
  }): Recorder;
};

/**
 * A clock far ahead, under which every fixture is old enough to be proven. It
 * tells the recorder that a file and its rewriting cannot share one stamp, so a
 * case that rewrites a file in place first waits for the next one.
 */
const now = (): bigint => 1n << 62n;

/** The clock a program has, which leaves a stamp of this moment unproven. */
const live = (): bigint => BigInt(Date.now()) * 1_000_000n;

const createResolutionInputRecorder = (
  options: { extensions: string[] },
  clock = now,
): Recorder =>
  native.createResolutionInputRecorder({ ...options, now: clock });

/**
 * Verifies a resolution records what the resolver read, as it was before the
 * resolver ran, and nothing the resolver could not read.
 *
 * Node selects actual owned modules between recorder begin/end calls. Changes
 * in that window must withdraw proof while stable selected-and-nearer inputs
 * retain their independently computed content and absence observations. A
 * search that went on past the resolver's own end made one descriptor thousands
 * of inputs that every later load proved again.
 *
 * 1. Resolve scoped, unscoped, conditional and subpath mappings through Node.
 * 2. Create nearer packages or mutate local/linked inputs in the phase window.
 * 3. Contrast stable reusable proof with changed and failed-resolution inputs.
 * 4. Compare the whole input set of a package with 200 exports, of a package that
 *    names itself and of an absolute path without an importer.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the shared production recorder around actual createRequire.resolve, then checks its final input/proof envelope and the records it hands to a caller. The nearer scoped creation is inside an existing scope directory, the missing witness that post-resolution root metadata cannot recover.
 * @evidence contracts/testing.md#independent-expectations Node supplies selected paths; SHA-256 over literal authored bytes and native realpath supply stable proof expectations, and the literal input sets follow Node's documented resolution order over the authored layout. Changed inputs must remain listed without either reusable proof, never acquire the later bytes as an earlier observation.
 * @evidence contracts/testing.md#distinguishing-cases Covers stable/moved scoped and unscoped mappings, direct scoped resolution, subpaths, conditional unrelated targets, file-URL importers, a TypeScript source appearing beside a JavaScript target, local byte mutation after a clock step and within one, equal-byte replacement, linked target replacement, caught missing resolution, a declared export target that appears, names encoded as a URL in a specifier, a map and a subpath, and repeated first-witness authority. Exact input sets show that unused exports, farther roots and an importer manifest that does not name the package are no inputs.
 * @evidence contracts/testing.md#execution-ownership One discoverable source unit exercises recorder and Node resolution over owned files in process. It installs no consumer or hook, builds no native artifact, and does not claim descriptor or embedded-host acceptance. Cases aggregate failures and cleanup owns only the fresh root.
 */
export function test_resolution_input_recorder_preserves_mapped_resolution_witnesses(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-mapped-witness-")),
  );
  const failures: Error[] = [];
  const write = (file: string, bytes: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  };
  const packageAt = (directory: string, value: string): string => {
    write(path.join(directory, "package.json"), '{"main":"index.cjs"}');
    const file = path.join(directory, "index.cjs");
    write(file, value);
    return file;
  };
  const digest = (value: string): string =>
    crypto.createHash("sha256").update(value).digest("hex");
  const refused = (result: Observation, file: string): void => {
    assert.ok(result.inputs.includes(file), file);
    assert.equal(Object.hasOwn(result.hashes, file), false, file);
    assert.equal(Object.hasOwn(result.realpaths, file), false, file);
    assert.equal(result.complete, true);
  };
  const check = (name: string, run: (directory: string) => void): void => {
    try {
      run(path.join(root, name));
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  /** Resolve `#dep` of an importer whose manifest maps it to `target`. */
  const mapped = (
    parent: string,
    target: unknown,
    extensions: string[] = [".cjs"],
    importer: string = parent,
    clock = now,
  ) => {
    write(parent, "// importer");
    write(
      path.join(path.dirname(parent), "package.json"),
      JSON.stringify({ imports: { "#dep": target } }),
    );
    const recorder = createResolutionInputRecorder({ extensions }, clock);
    return {
      recorder,
      begin: () => recorder.beginResolution("#dep", importer),
      resolve: () => createRequire(parent).resolve("#dep"),
    };
  };
  try {
    for (const [name, target, direct, mutate] of [
      ["mapped-scoped-stable", "@scope/pkg", false, false],
      ["mapped-scoped-created", "@scope/pkg", false, true],
      ["direct-scoped-created", "@scope/pkg", true, true],
      ["mapped-unscoped-created", "pkg", false, true],
      ["mapped-subpath-created", "@scope/pkg/sub.cjs", false, true],
    ] as const)
      check(name, (directory) => {
        const app = path.join(directory, "app");
        const parent = path.join(app, "entry.cjs");
        const { recorder } = mapped(parent, target, [
          ".cjs",
          ".js",
          ".json",
          ".node",
        ]);
        const packageName = target.startsWith("@") ? "@scope/pkg" : "pkg";
        const near = path.join(app, "node_modules", packageName);
        fs.mkdirSync(path.dirname(near), { recursive: true });
        const far = path.join(directory, "node_modules", packageName);
        const farEntry = packageAt(far, "module.exports='FAR';");
        if (target.endsWith("/sub.cjs"))
          write(path.join(far, "sub.cjs"), "module.exports='SUB';");
        const specifier = direct ? target : "#dep";
        const token = recorder.beginResolution(specifier, parent);
        const selected = createRequire(parent).resolve(specifier);
        assert.equal(
          selected,
          target.endsWith("/sub.cjs") ? path.join(far, "sub.cjs") : farEntry,
        );
        if (mutate) packageAt(near, "module.exports='NEAR';");
        recorder.endResolution(token, selected);
        const taken = recorder.takeInputs();
        const result = recorder.finish();
        const withdrawn = recorder.takeInputs();
        assert.deepEqual(recorder.takeInputs(), []);
        for (const file of [near, path.join(near, "package.json")]) {
          const first = taken.find((input) => input.resolved === file);
          assert.ok(first !== undefined && first.unstable === undefined, file);
          assert.equal(typeof first.signature, "string");
          assert.equal(first.hash, null);
          assert.equal(first.realpath, null);
          if (mutate) {
            refused(result, file);
            assert.deepEqual(
              withdrawn.find((input) => input.resolved === file),
              { resolved: file, unstable: true },
            );
          } else {
            assert.equal(result.hashes[file], null);
            assert.equal(result.realpaths[file], null);
          }
        }
        if (!mutate) {
          assert.deepEqual(withdrawn, []);
          assert.deepEqual(
            taken.map((input) => input.resolved).sort(),
            result.inputs,
          );
          const entry = taken.find((input) => input.resolved === farEntry);
          assert.ok(entry !== undefined && entry.unstable === undefined);
          assert.equal(entry.hash, digest("module.exports='FAR';"));
          assert.equal(entry.realpath, fs.realpathSync.native(farEntry));
          assert.equal(result.hashes[farEntry], entry.hash);
          assert.equal(result.realpaths[farEntry], entry.realpath);
          assert.equal(result.complete, true);
        }
      });
    check("conditional-cutoff", (directory) => {
      const parent = path.join(directory, "app", "entry.cjs");
      const { recorder, begin, resolve } = mapped(
        parent,
        { require: "@scope/pkg", default: "unused" },
        [".cjs", ".js"],
        pathToFileURL(parent).href,
      );
      const selected = packageAt(
        path.join(directory, "node_modules", "@scope/pkg"),
        "module.exports=1;",
      );
      const token = begin();
      assert.equal(resolve(), selected);
      recorder.endResolution(token, selected);
      const result = recorder.finish();
      assert.equal(result.hashes[selected], digest("module.exports=1;"));
      assert.ok(
        !result.inputs.some((file) => file.includes(`${path.sep}unused`)),
      );
      assert.ok(
        !result.inputs.includes(
          path.join(root, "node_modules", "@scope/pkg", "package.json"),
        ),
      );
    });
    check("javascript-source-candidate", (directory) => {
      const { recorder, begin, resolve } = mapped(
        path.join(directory, "app", "entry.cjs"),
        "@scope/pkg/implementation.js",
        [".js"],
      );
      const pkg = path.join(directory, "node_modules", "@scope/pkg");
      packageAt(pkg, "module.exports=0;");
      const selected = path.join(pkg, "implementation.js");
      const source = path.join(pkg, "implementation.ts");
      write(selected, "module.exports=1;");
      const token = begin();
      assert.equal(resolve(), selected);
      write(source, "export default 2;");
      recorder.endResolution(token, selected);
      refused(recorder.finish(), source);
    });
    // A text of the same size, written within one step of the filesystem's
    // clock, leaves the stamps of the first. Only the recorder's own clock tells
    // that such a file is too new to be proven.
    for (const [name, replaces, settles, atOnce] of [
      ["local-changed", false, false, false],
      ["local-changed-at-once", false, false, true],
      ["local-equal-byte-replacement", true, false, false],
      ["repeated-first-witness", false, true, false],
    ] as const)
      check(name, (directory) => {
        const selected = path.join(directory, "local.cjs");
        const { recorder, begin, resolve } = mapped(
          path.join(directory, "entry.cjs"),
          "./local.cjs",
          undefined,
          undefined,
          atOnce ? live : now,
        );
        write(selected, "module.exports=1;");
        const change = (): void => {
          if (!replaces) {
            if (!atOnce) nextFilesystemTick();
            return write(selected, "module.exports=2;");
          }
          const before = fs.statSync(selected, { bigint: true });
          fs.renameSync(selected, selected + ".original");
          write(selected, "module.exports=1;");
          const after = fs.statSync(selected, { bigint: true });
          assert.ok(before.dev !== after.dev || before.ino !== after.ino);
        };
        const token = begin();
        assert.equal(resolve(), selected);
        if (!settles) change();
        recorder.endResolution(token, selected);
        if (settles) change();
        else refused(recorder.finish(), selected);
        // Settling the same selection again cannot restore the proof.
        recorder.endResolution(begin(), resolve());
        refused(recorder.finish(), selected);
      });
    check("failed-created", (directory) => {
      const { recorder, begin, resolve } = mapped(
        path.join(directory, "entry.cjs"),
        "@scope/pkg",
      );
      const token = begin();
      assert.throws(resolve);
      const created = path.join(directory, "node_modules", "@scope/pkg");
      packageAt(created, "module.exports=1;");
      recorder.endResolution(token, undefined);
      const result = recorder.finish();
      for (const file of [created, path.join(created, "package.json")])
        refused(result, file);
    });
    check("export-target-created", (directory) => {
      const parent = path.join(directory, "entry.cjs");
      const pkg = path.join(directory, "node_modules", "pkg");
      const target = path.join(pkg, "lib", "sub.cjs");
      write(parent, "// importer");
      write(
        path.join(pkg, "package.json"),
        '{"exports":{"./sub":"./lib/sub.cjs","./other":"./other.cjs"}}',
      );
      const recorder = createResolutionInputRecorder({ extensions: [".cjs"] });
      const resolve = () => createRequire(parent).resolve("pkg/sub");
      const token = recorder.beginResolution("pkg/sub", parent);
      assert.throws(resolve);
      recorder.endResolution(token, undefined);
      const result = recorder.finish();
      assert.equal(result.hashes[target], null);
      assert.ok(!result.inputs.includes(path.join(pkg, "other.cjs")));
      write(target, "module.exports=1;");
      assert.equal(resolve(), target);
      refused(recorder.finish(), target);
    });
    check("a file named as a URL", (directory) => {
      const parent = path.join(directory, "entry.cjs");
      const pkg = path.join(directory, "node_modules", "pkg");
      const bare = path.join(directory, "node_modules", "bare");
      write(parent, "// importer");
      write(
        path.join(directory, "package.json"),
        '{"imports":{"#one":"./my%20one.cjs","#all/*":"./all/*.cjs"}}',
      );
      write(
        path.join(pkg, "package.json"),
        '{"exports":{"./sub":"./my%20sub.cjs"}}',
      );
      write(path.join(bare, "package.json"), "{}");
      const observed = (specifier: string, selected?: string) => {
        const recorder = createResolutionInputRecorder({
          extensions: [".cjs"],
        });
        const token = recorder.beginResolution(specifier, parent);
        recorder.endResolution(token, selected);
        return recorder.finish();
      };
      // A map is read as a URL by `require` too, so Node confirms these.
      for (const [specifier, file] of [
        ["#one", path.join(directory, "my one.cjs")],
        ["#all/my%20two", path.join(directory, "all", "my two.cjs")],
        ["pkg/sub", path.join(pkg, "my sub.cjs")],
      ] as const) {
        assert.throws(() => createRequire(parent).resolve(specifier));
        assert.equal(observed(specifier).hashes[file], null, specifier);
        write(file, "module.exports=1;");
        assert.equal(createRequire(parent).resolve(specifier), file);
        const result = observed(specifier, file);
        assert.equal(result.hashes[file], digest("module.exports=1;"));
        assert.ok(
          !result.inputs.some((input) => input.endsWith(".mts")),
          `${specifier} is found, not searched for in every spelling`,
        );
      }
      // Only an `import` reads these as URLs.
      for (const [specifier, base] of [
        ["./my%20data", path.join(directory, "my data")],
        ["./my%20data?raw#part", path.join(directory, "my data")],
        ["bare/my%20data", path.join(bare, "my data")],
      ] as const)
        assert.equal(observed(specifier).hashes[`${base}.cjs`], null);
      // `require` refuses the decoded file, and its own spellings stay inputs.
      const literal = path.join(directory, "my%20data");
      write(path.join(directory, "my data.cjs"), "module.exports=1;");
      assert.throws(() => createRequire(parent).resolve("./my%20data"));
      assert.equal(observed("./my%20data").hashes[`${literal}.mts`], null);
      // Neither an encoded separator nor a broken escape names another file.
      for (const [specifier, other] of [
        ["./a%2Fb", path.join(directory, "a", "b.cjs")],
        ["./a%5cb", path.join(directory, "a\\b.cjs")],
      ] as const)
        assert.ok(!observed(specifier).inputs.includes(other), specifier);
      const broken = path.join(directory, "100%.cjs");
      assert.equal(observed("./100%").hashes[broken], null);
    });
    for (const changed of [false, true])
      check(changed ? "linked-retarget" : "linked-stable", (directory) => {
        const { recorder, begin, resolve } = mapped(
          path.join(directory, "app", "entry.cjs"),
          "@scope/pkg",
        );
        const first = path.join(directory, "first");
        const second = path.join(directory, "second");
        const selected = packageAt(first, "module.exports=1;");
        packageAt(second, "module.exports=1;");
        const link = path.join(directory, "app", "node_modules", "@scope/pkg");
        const linkTo = (target: string): void =>
          fs.symlinkSync(
            target,
            link,
            process.platform === "win32" ? "junction" : "dir",
          );
        fs.mkdirSync(path.dirname(link), { recursive: true });
        linkTo(first);
        const token = begin();
        assert.equal(resolve(), selected);
        if (changed) {
          fs.unlinkSync(link);
          linkTo(second);
        }
        recorder.endResolution(token, selected);
        const result = recorder.finish();
        const file = path.join(link, "index.cjs");
        if (changed) refused(result, file);
        else {
          assert.equal(result.hashes[file], digest("module.exports=1;"));
          assert.equal(
            result.realpaths[file],
            fs.realpathSync.native(selected),
          );
          assert.equal(result.complete, true);
        }
      });
    check("only what the resolver reads is an input", (directory) => {
      const exported = Object.fromEntries(
        Array.from({ length: 200 }, (_, index) => [
          `./feature-${index}`,
          { types: `./lib/${index}.d.ts`, default: `./lib/${index}.js` },
        ]),
      );
      const app = path.join(directory, "app");
      const pkg = path.join(directory, "node_modules", "pkg");
      write(
        path.join(app, "package.json"),
        JSON.stringify({ name: "app", exports: "./index.cjs" }),
      );
      write(path.join(app, "index.cjs"), "module.exports='SELF';");
      write(path.join(app, "plugin.js"), "module.exports='PLUGIN';");
      write(
        path.join(pkg, "package.json"),
        JSON.stringify({ exports: { ".": "./index.cjs", ...exported } }),
      );
      write(path.join(pkg, "index.cjs"), "module.exports='PKG';");
      const importer = path.join(app, "index.cjs");
      const plugin = path.join(app, "plugin");
      const near = path.join(app, "node_modules", "pkg");
      for (const [specifier, parent, selected, inputs] of [
        [
          "pkg",
          importer,
          path.join(pkg, "index.cjs"),
          [
            near,
            `${near}.js`,
            path.join(near, "package.json"),
            pkg,
            path.join(pkg, "index.cjs"),
            path.join(pkg, "package.json"),
          ],
        ],
        ["app", importer, importer, [importer, path.join(app, "package.json")]],
        [
          plugin,
          undefined,
          `${plugin}.js`,
          [path.join(app, "package.json"), plugin, `${plugin}.js`],
        ],
      ] as const) {
        const recorder =
          parent === undefined
            ? openRecorder({ now })
            : createResolutionInputRecorder({ extensions: [".js"] });
        const token = recorder.beginResolution(specifier, parent);
        assert.equal(createRequire(importer).resolve(specifier), selected);
        recorder.endResolution(token, selected);
        const result = recorder.finish();
        assert.deepEqual(result.inputs, [...inputs].sort(), specifier);
        assert.deepEqual(Object.keys(result.hashes).sort(), result.inputs);
      }
    });
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (cause) {
      failures.push(new Error("owned root cleanup", { cause }));
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(failures, "Mapped resolution witnesses");
}
