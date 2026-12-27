import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PluginCacheRecord } from "../../../../../packages/ttsc/src/plugin/internal/PluginCacheRecord";
import { HostInputObservationPhase } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputObservationPhase";
import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { declaresHostInputReads } from "../../../../../packages/ttsc/src/plugin/internal/load/declaresHostInputReads";

/**
 * Verifies descriptor persistence follows supplied content and physical proofs.
 *
 * These authored evaluations exercise declaration and cache policy, not a
 * descriptor producer's completeness or honesty. A cache miss requests another
 * evaluation from the caller; this unit does not execute that evaluator.
 *
 * 1. Contrast declaration presence and key coverage with value validation.
 * 2. Retarget a link with identical bytes. Check both a module and a file whose
 *    physical identity only the descriptor declared.
 * 3. Refuse incomplete/conflicting proofs and malformed or unreadable entries.
 *    Require a stored entry to name each ordinary input once.
 * 4. Write into a default workspace store, which is marked before its first entry,
 *    and age an entry that only a hit may date again.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual declaresHostInputReads and PluginDescriptorEvaluationCache.write/read on private files. Literal declaration booleans, exact returned evaluations, absent publication and null misses distinguish declaration, persistence and currentness.
 * @evidence contracts/testing.md#independent-expectations Independent SHA-256 over authored bytes and native realpath over owned inputs supply observations; unchanged inputs permit the exact authored answer, changed bytes/candidate existence/physical target require null. Explicit declaration tables and writer refusals are contract expectations, not outputs copied from cache helpers.
 * @evidence contracts/testing.md#distinguishing-cases Compares hash-only and paired declarations, normalized conflicts in both maps, repeated rows, missing proofs and equal-byte target changes. Covers content restoration, missing candidates, directories and unreadable files, usage dates, default store ownership, old formats and damaged records. The unreadable file uses an authored observation.
 * @evidence contracts/testing.md#execution-ownership One matching source unit directly invokes production-used policies without locate, evaluator, Go, compiler, installation or product host. Native files and a Windows junction/POSIX directory link are owned inputs; failures are aggregated and final root cleanup errors retained. Authored observation completeness is a premise, not producer or atomic-snapshot certification; selection/runtime remain unexecuted.
 */
export function test_descriptor_evaluation_cache_preserves_declared_observation_policy(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-descriptor-policy-")),
  );
  const failures: Error[] = [];
  const check = (name: string, operation: () => void): void => {
    try {
      operation();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  const digest = (bytes: string): string =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  const input = path.join(root, "descriptor.cjs");
  const external = path.join(root, "settings.json");
  const alternate = `${root}${path.sep}.${path.sep}settings.json`;
  const missing = path.join(root, "optional.cjs");
  const bytes = "descriptor input\n";
  const settings = '{"value":"first"}\n';
  try {
    fs.writeFileSync(input, bytes, "utf8");
    fs.writeFileSync(external, settings, "utf8");
    const rows: readonly [string, unknown, boolean][] = [
      ["absent descriptor", undefined, false],
      ["null descriptor", null, false],
      ["array descriptor", [], false],
      ["undeclared reads", {}, false],
      ["null fingerprints", { hostInputHashes: null }, false],
      ["array fingerprints", { hostInputHashes: [] }, false],
      ["explicit no reads", { hostInputHashes: {} }, true],
      ["declared empty inputs", { hostInputs: [], hostInputHashes: {} }, true],
      [
        "missing fingerprint key",
        { hostInputs: [input], hostInputHashes: {} },
        false,
      ],
      ["nonstring input", { hostInputs: [0], hostInputHashes: {} }, false],
      ["nonarray inputs", { hostInputs: input, hostInputHashes: {} }, false],
      [
        "covered resolved spelling",
        {
          hostInputs: [
            `${root}${path.sep}child${path.sep}..${path.sep}descriptor.cjs`,
          ],
          hostInputHashes: { [input]: digest(bytes) },
        },
        true,
      ],
      [
        "declaration does not validate values",
        { hostInputs: [input], hostInputHashes: { [input]: 42 } },
        true,
      ],
    ];
    for (const [name, descriptor, expected] of rows)
      check(`declaration/${name}`, () =>
        assert.equal(declaresHostInputReads(descriptor), expected),
      );
    const evaluation = (): PluginDescriptorEvaluationCache.IEvaluation => ({
      descriptor: { name: "authored", hostInputHashes: {} },
      hostInputHashes: { [input]: digest(bytes) },
      hostInputRealpaths: { [input]: fs.realpathSync.native(input) },
      inputs: [input],
      observationsComplete: true,
    });
    const refusals: readonly [
      string,
      (value: PluginDescriptorEvaluationCache.IEvaluation) => void,
    ][] = [
      [
        "incomplete",
        (value) => {
          value.observationsComplete = false;
        },
      ],
      [
        "undeclared",
        (value) => {
          value.descriptor = {};
        },
      ],
      [
        "missing hash",
        (value) => {
          value.hostInputHashes = {};
        },
      ],
      [
        "missing realpath",
        (value) => {
          value.hostInputRealpaths = {};
        },
      ],
      [
        "conflicting content",
        (value) => {
          value.descriptor = { hostInputHashes: { [input]: digest("other") } };
        },
      ],
      [
        "conflicting normalized hashes",
        (value) => {
          value.descriptor = {
            hostInputs: [external],
            hostInputHashes: {
              [alternate]: digest("other"),
              [external]: digest(settings),
            },
          };
        },
      ],
      [
        "conflicting normalized targets",
        (value) => {
          value.descriptor = {
            hostInputs: [external],
            hostInputHashes: { [external]: digest(settings) },
            hostInputRealpaths: { [alternate]: null, [external]: external },
          };
        },
      ],
      [
        "declared target contradicts evaluation",
        (value) => {
          value.descriptor = {
            hostInputs: [input],
            hostInputHashes: { [input]: digest(bytes) },
            hostInputRealpaths: { [input]: external },
          };
        },
      ],
      [
        "invalid declared value",
        (value) => {
          value.descriptor = { hostInputHashes: { [input]: 42 } };
        },
      ],
      [
        "relative declared key",
        (value) => {
          value.descriptor = {
            hostInputHashes: { "relative.txt": digest(bytes) },
          };
        },
      ],
      [
        "empty proof",
        (value) => {
          value.inputs = [];
          value.hostInputHashes = {};
          value.hostInputRealpaths = {};
        },
      ],
      [
        "observation of a path that is no input",
        (value) => {
          value.hostInputHashes[external] = digest(settings);
        },
      ],
    ];
    for (const [name, mutate] of refusals)
      check(`write/${name}`, () => {
        const value = evaluation();
        mutate(value);
        const entry = path.join(root, "refusals", `${name}.json`);
        PluginDescriptorEvaluationCache.write(entry, value);
        assert.equal(fs.existsSync(entry), false);
        assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      });
    check("unchanged/content moved/restored", () => {
      const entry = path.join(root, "unchanged.json");
      const value = evaluation();
      const before = JSON.stringify(value);
      PluginDescriptorEvaluationCache.write(entry, value);
      assert.equal(JSON.stringify(value), before);
      assert.deepEqual(PluginDescriptorEvaluationCache.read(entry), value);
      try {
        const metadata = fs.statSync(input);
        fs.writeFileSync(input, "different input!\n", "utf8");
        fs.utimesSync(input, metadata.atime, metadata.mtime);
        assert.equal(fs.statSync(input).size, metadata.size);
        assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
        fs.writeFileSync(input, bytes, "utf8");
        assert.deepEqual(PluginDescriptorEvaluationCache.read(entry), value);
        fs.rmSync(input);
        assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      } finally {
        fs.writeFileSync(input, bytes, "utf8");
      }
    });
    check("a hit dates the entry, a miss leaves it", () => {
      const entry = path.join(root, "dated.json");
      PluginDescriptorEvaluationCache.write(entry, evaluation());
      const aged = new Date("2001-01-01T00:00:00Z");
      try {
        fs.utimesSync(entry, aged, aged);
        fs.writeFileSync(input, "moved input\n", "utf8");
        assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
        assert.equal(fs.statSync(entry).mtimeMs, aged.getTime());
      } finally {
        fs.writeFileSync(input, bytes, "utf8");
      }
      assert.notEqual(PluginDescriptorEvaluationCache.read(entry), null);
      assert.ok(fs.statSync(entry).mtimeMs > aged.getTime());
    });
    check("default workspace store", () => {
      const store = (workspace: string): string => {
        const modules = path.join(root, workspace, "node_modules");
        fs.mkdirSync(modules, { recursive: true });
        return path.join(modules, ".cache", "ttsc");
      };
      const value = evaluation();
      const own = store("own");
      const foreign = path.join(root, "foreign", "descriptors", "entry.json");
      PluginDescriptorEvaluationCache.write(foreign, value, own);
      assert.deepEqual(
        [fs.existsSync(foreign), fs.existsSync(own)],
        [false, false],
        "an entry of another folder is not written, and no root is marked",
      );
      const entry = path.join(own, "descriptors", "entry.json");
      PluginDescriptorEvaluationCache.write(entry, value, own);
      assert.equal(
        fs.readFileSync(path.join(own, ".workspace-root"), "utf8"),
        "1\n",
      );
      assert.deepEqual(PluginDescriptorEvaluationCache.read(entry), value);

      const refused = store("refused");
      fs.mkdirSync(path.join(refused, ".workspace-root"), { recursive: true });
      const unmarked = path.join(refused, "descriptors", "entry.json");
      PluginDescriptorEvaluationCache.write(unmarked, value, refused);
      assert.equal(fs.existsSync(unmarked), false);
    });
    check("folder and unreadable file reached through a link", () => {
      const target = path.join(root, "folder");
      const alias = path.join(root, "folder-alias");
      const locked = path.join(alias, "locked.txt");
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, "locked.txt"), bytes, "utf8");
      fs.symlinkSync(
        target,
        alias,
        process.platform === "win32" ? "junction" : "dir",
      );
      const value = evaluation();
      value.inputs = [alias, locked];
      value.hostInputHashes = {
        [alias]: digest("ttsc:host-input:directory\0"),
        [locked]: null,
      };
      value.hostInputRealpaths = {
        [alias]: target,
        [locked]: path.join(target, "locked.txt"),
      };
      const entry = path.join(root, "folder.json");
      PluginDescriptorEvaluationCache.write(entry, value);
      assert.deepEqual(
        PluginDescriptorEvaluationCache.read(
          entry,
          HostInputObservationPhase.create({ readFile: () => undefined }),
        ),
        value,
      );
      assert.equal(
        PluginDescriptorEvaluationCache.read(entry),
        null,
        "a file that can be read again is another state",
      );
    });
    check("prior producer proof generation", () => {
      const entry = path.join(root, "previous-generation.json");
      const value = evaluation();
      PluginDescriptorEvaluationCache.write(entry, value);
      assert.deepEqual(PluginDescriptorEvaluationCache.read(entry), value);
      const stored = PluginCacheRecord.read(entry) as { format: string };
      stored.format = "ttsc-descriptor-evaluation-v8";
      fs.writeFileSync(entry, PluginCacheRecord.encode(entry, stored));
      assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      PluginDescriptorEvaluationCache.write(entry, value);
      assert.deepEqual(PluginDescriptorEvaluationCache.read(entry), value);
    });
    check("missing candidate appearance", () => {
      const entry = path.join(root, "candidate.json");
      const value = evaluation();
      value.inputs.push(missing);
      value.hostInputHashes[missing] = null;
      value.hostInputRealpaths[missing] = null;
      PluginDescriptorEvaluationCache.write(entry, value);
      assert.deepEqual(PluginDescriptorEvaluationCache.read(entry), value);
      const text = fs.readFileSync(entry, "utf8");
      for (const file of value.inputs)
        assert.equal(
          text.split(JSON.stringify(file)).length - 1,
          1,
          `an entry names each input once: ${file}`,
        );
      fs.writeFileSync(missing, "optional\n", "utf8");
      assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      fs.rmSync(missing);
      assert.deepEqual(PluginDescriptorEvaluationCache.read(entry), value);
    });
    check("declared external content without physical observation", () => {
      const entry = path.join(root, "external.json");
      const value = evaluation();
      value.descriptor = {
        name: "external",
        hostInputs: [external],
        hostInputHashes: { [external]: digest(settings) },
      };
      PluginDescriptorEvaluationCache.write(entry, value);
      const phase = HostInputObservationPhase.create();
      assert.deepEqual(
        PluginDescriptorEvaluationCache.read(entry, phase),
        value,
      );
      assert.deepEqual(
        [phase.hashes.has(external), phase.realpaths.has(external)],
        [true, false],
      );
      fs.writeFileSync(external, '{"value":"second"}\n', "utf8");
      assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
    });
    check("external target changed behind equal bytes", () => {
      const first = path.join(root, "first");
      const second = path.join(root, "second");
      const alias = path.join(root, "alias");
      for (const target of [first, second]) {
        fs.mkdirSync(target);
        fs.writeFileSync(path.join(target, "input.txt"), bytes, "utf8");
      }
      fs.symlinkSync(
        first,
        alias,
        process.platform === "win32" ? "junction" : "dir",
      );
      const linked = path.join(alias, "input.txt");
      const value = evaluation();
      value.inputs = [linked];
      value.hostInputHashes = { [linked]: digest(bytes) };
      value.hostInputRealpaths = { [linked]: fs.realpathSync.native(linked) };
      const entry = path.join(root, "physical.json");
      PluginDescriptorEvaluationCache.write(entry, value);
      assert.deepEqual(PluginDescriptorEvaluationCache.read(entry), value);
      const declared = evaluation();
      declared.descriptor = {
        hostInputs: [linked],
        hostInputHashes: value.hostInputHashes,
        hostInputRealpaths: value.hostInputRealpaths,
      };
      const record = path.join(root, "declared-target.json");
      PluginDescriptorEvaluationCache.write(record, declared);
      assert.deepEqual(PluginDescriptorEvaluationCache.read(record), declared);
      fs.unlinkSync(alias);
      fs.symlinkSync(
        second,
        alias,
        process.platform === "win32" ? "junction" : "dir",
      );
      assert.equal(fs.readFileSync(linked, "utf8"), bytes);
      assert.notEqual(
        fs.realpathSync.native(linked),
        value.hostInputRealpaths[linked],
      );
      assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      assert.equal(PluginDescriptorEvaluationCache.read(record), null);
    });
    check("invalid/unreadable entry", () => {
      const entry = path.join(root, "invalid.json");
      assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      fs.writeFileSync(entry, "{not json", "utf8");
      assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      PluginDescriptorEvaluationCache.write(entry, evaluation());
      const stored = PluginCacheRecord.read(entry) as { format: string };
      stored.format = "foreign-format";
      fs.writeFileSync(entry, PluginCacheRecord.encode(entry, stored));
      assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      fs.rmSync(entry);
      fs.mkdirSync(entry);
      assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
    });
    const damages: readonly [string, Record<string, unknown>][] = [
      ["no inputs", { inputs: undefined }],
      ["empty proof", { inputs: [] }],
      ["empty row", { inputs: [[]] }],
      ["unnamed input", { inputs: [[42, digest(bytes)]] }],
      ["row without a list", { inputs: [input] }],
      ["overlong row", { inputs: [[input, digest(bytes), input, input]] }],
      ["invalid hash", { inputs: [[input, 42]] }],
      ["invalid realpath", { inputs: [[input, digest(bytes), 42]] }],
      [
        "contradictory duplicate rows",
        {
          inputs: [
            [input, digest("other")],
            [input, digest(bytes)],
          ],
        },
      ],
      [
        "unproved declared input",
        { descriptor: { hostInputs: [external], hostInputHashes: {} } },
      ],
      [
        "undeclared external target",
        {
          descriptor: {
            hostInputHashes: {},
            hostInputRealpaths: { [external]: external },
          },
        },
      ],
      [
        "malformed target map",
        { descriptor: { hostInputHashes: {}, hostInputRealpaths: [] } },
      ],
      [
        "relative external target",
        {
          descriptor: {
            hostInputs: [input],
            hostInputHashes: { [input]: digest(bytes) },
            hostInputRealpaths: { [input]: "descriptor.cjs" },
          },
        },
      ],
      ["no descriptor", { descriptor: undefined }],
      [
        "contradicting declaration",
        { descriptor: { hostInputHashes: { [input]: digest("other") } } },
      ],
    ];
    for (const [name, damage] of damages)
      check(`read/${name}`, () => {
        const entry = path.join(root, `${name}.json`);
        PluginDescriptorEvaluationCache.write(entry, evaluation());
        assert.notEqual(PluginDescriptorEvaluationCache.read(entry), null);
        const stored = PluginCacheRecord.read(entry) as object;
        fs.writeFileSync(
          entry,
          PluginCacheRecord.encode(entry, { ...stored, ...damage }),
        );
        assert.equal(PluginDescriptorEvaluationCache.read(entry), null);
      });
  } catch (cause) {
    failures.push(new Error("fixture preparation", { cause }));
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (cause) {
      failures.push(new Error("fixture cleanup", { cause }));
    }
  }
  if (failures.length !== 0) {
    const names = failures.map((error) => error.message).join(", ");
    throw new AggregateError(
      failures,
      `descriptor declaration/cache policy: ${names}`,
    );
  }
}
