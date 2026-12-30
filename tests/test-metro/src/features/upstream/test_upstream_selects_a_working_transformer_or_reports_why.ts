import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";

import type { UpstreamTransformer } from "../../../../../packages/metro/src/core/UpstreamTransformer";
import {
  locateProjectUpstreamTransformer,
  resolveUpstreamTransformer,
} from "../../../../../packages/metro/src/core/upstream";

/**
 * Verifies the upstream transformer is the first installed candidate, and that
 * a broken installation reports its own failure instead of its absence.
 *
 * An absent candidate is ordinary, because a project installs only its own
 * stack. A candidate that resolves and then throws is a broken install. Reading
 * that as absence would select a transformer of another stack, or tell the user
 * to install what is already there.
 *
 * 1. Select with loaders that offer all, two, one and no candidates, and with an
 *    empty configured path.
 * 2. Load configured modules through the real `require`: two absent ones, one that
 *    throws, one whose dependency is missing and one whose manifest is
 *    damaged.
 * 3. Make the first candidate throw while later ones load, and assert its failure
 *    surfaces.
 * 4. Locate candidates from a project whose resolver answers, reports each code of
 *    an absent entry, or fails for another reason.
 *
 * @evidence contracts/testing.md#behavioral-verification The real resolver runs with injected loaders for selection and with its own require loader for configured modules. Each row asserts the selected specifier, or the complete message and the cause.
 * @evidence contracts/testing.md#independent-expectations The three specifiers, both absence messages and the authored module errors are literals; none is read from UPSTREAM_CANDIDATES.
 * @evidence contracts/testing.md#distinguishing-cases Absence by an unknown package and by an unexported subpath carries no cause. A top-level throw and a missing transitive dependency both carry theirs. A throwing first candidate does not fall through, while an absent one does. A project lookup passes over three absence codes and rethrows an access failure.
 * @evidence contracts/testing.md#execution-ownership Unit layer: both lookups run in-process over two temporary CommonJS files. No compile, install or Metro host is involved.
 */
export async function test_upstream_selects_a_working_transformer_or_reports_why(): Promise<void> {
  const expo = "@expo/metro-config/babel-transformer";
  const native = "@react-native/metro-babel-transformer";
  const legacy = "metro-react-native-babel-transformer";
  const tagged = (name: string): UpstreamTransformer =>
    ({ transform: async () => ({ ast: { name } }) }) as UpstreamTransformer;

  const ledger = new TestFailureLedger();

  // 1. The order of candidates.
  for (const [name, configured, installed, selected] of [
    ["all installed", undefined, [expo, native, legacy], expo],
    ["without Expo", undefined, [native, legacy], native],
    ["legacy only", undefined, [legacy], legacy],
    ["empty configured path", "", ["", expo, native, legacy], expo],
  ] as const) {
    await ledger.rowAsync(`candidate order: ${name}`, async () => {
      const upstream = resolveUpstreamTransformer(configured, (specifier) =>
        (installed as readonly string[]).includes(specifier)
          ? tagged(specifier)
          : undefined,
      );
      const { ast } = await upstream.transform({
        filename: "",
        options: {},
        src: "",
      });
      assert.deepEqual(ast, { name: selected }, name);
    });
  }
  ledger.row("candidate order: none installed", () => {
    assert.throws(
      () => resolveUpstreamTransformer(undefined, () => undefined),
      /^Error: \[@ttsc\/metro\] Could not find an upstream Metro transformer\./,
      "none installed",
    );
  });

  // 2. Configured modules through the production loader.
  const root = TestProject.tmpdir("ttsc-metro-upstream-");
  TestProject.writeFiles(root, {
    "damaged/package.json": "{",
    "missing.cjs": 'require("@@ttsc-metro-absent-dependency@@");\n',
    "throwing.cjs": 'throw new Error("upstream dependency ABI mismatch");\n',
  });
  const failure = (configured: string): Error => {
    try {
      resolveUpstreamTransformer(configured);
    } catch (error) {
      return error as Error;
    }
    return assert.fail(`${configured} must not resolve`);
  };
  for (const absent of [
    "@@ttsc-metro-absent-candidate@@",
    "typescript/@@ttsc-metro-absent-subpath@@",
  ]) {
    ledger.row(`absent configured module: ${absent}`, () => {
      const error = failure(absent);
      assert.equal(
        error.message,
        `[@ttsc/metro] Could not load the configured upstream transformer: ${absent}`,
      );
      assert.equal(error.cause, undefined, absent);
    });
  }
  for (const [file, diagnostic] of [
    ["throwing.cjs", /^upstream dependency ABI mismatch$/],
    ["missing.cjs", /@@ttsc-metro-absent-dependency@@/],
    ["damaged", /package\.json/],
  ] as const) {
    ledger.row(`broken configured module: ${file}`, () => {
      const configured = path.join(root, file);
      const error = failure(configured);
      const cause = error.cause;
      assert.ok(cause instanceof Error, `${file} keeps its original error`);
      assert.match(cause.message, diagnostic, file);
      assert.equal(typeof cause.stack, "string", file);
      assert.equal(
        error.message,
        `[@ttsc/metro] Failed to load the configured upstream transformer "${configured}": ${cause.message}`,
      );
    });
  }

  // 3. A broken first candidate is not an absent one.
  ledger.row("broken first candidate surfaces original cause", () => {
    const boom = new Error("expo transformer boom");
    assert.throws(
      () =>
        resolveUpstreamTransformer(undefined, (specifier) => {
          if (specifier === expo) throw boom;
          return tagged(specifier);
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.cause, boom);
        assert.equal(
          error.message,
          `[@ttsc/metro] The upstream Metro transformer "${expo}" is installed but failed to initialize: expo transformer boom`,
        );
        return true;
      },
    );
    assert.throws(
      () =>
        resolveUpstreamTransformer(undefined, () => {
          throw "a bare string";
        }),
      /is installed but failed to initialize: a bare string$/,
    );
  });

  // 4. The config process only resolves, in the same order. The three codes of
  // an absent entry pass on, and any other failure is the project's own.
  const locate = (installed: readonly string[], code?: string) => {
    const asked: string[] = [];
    const located = locateProjectUpstreamTransformer((specifier) => {
      asked.push(specifier);
      if (installed.includes(specifier)) return `/app/${specifier}`;
      throw code === undefined
        ? null
        : Object.assign(new Error(code), { code });
    });
    return { asked, located };
  };
  ledger.row("locateProjectUpstreamTransformer selects first installed", () => {
    assert.deepEqual(locate([expo, native, legacy]), {
      asked: [expo],
      located: `/app/${expo}`,
    });
  });
  for (const code of [
    "MODULE_NOT_FOUND",
    "ERR_MODULE_NOT_FOUND",
    "ERR_PACKAGE_PATH_NOT_EXPORTED",
  ]) {
    ledger.row(`locateProjectUpstreamTransformer passes over ${code}`, () => {
      assert.deepEqual(locate([legacy], code), {
        asked: [expo, native, legacy],
        located: `/app/${legacy}`,
      });
      assert.equal(locate([], code).located, undefined, code);
    });
  }
  ledger.row(
    "locateProjectUpstreamTransformer rethrows non-absence errors",
    () => {
      assert.throws(() => locate([native], "EACCES"), { code: "EACCES" });
      assert.throws(
        () => locate([native]),
        (error) => error === null,
      );
    },
  );

  ledger.throwIfFailed("upstream transformer selection");
}
