import assert from "node:assert/strict";
import NativeModule, { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

import { CommonJsRuntimeSource } from "../../../../packages/ttsc/src/launcher/internal/runtime/CommonJsRuntimeSource";

/**
 * Verifies source bootstrap keeps CommonJS user bindings and resolution policy.
 *
 * Hoisted user declarations shadow wrapper parameters before the first source
 * statement. Removing the helper's public cache entry must also leave the
 * runtime's already-configured policy authoritative for the prepared body.
 *
 * 1. Compare native and prepared execution for each wrapper/global binding.
 * 2. Configure an owned alias policy and remove only the helper's cache entry.
 * 3. Assert the policy still resolves that alias, then restore owned state.
 * 4. Ask for the module API by a require and by an import, also where hooks serve
 *    it.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual CommonJsRuntimeSource.prepare and executes its output with vm.compileFunction; distinguishes hoisted filename binding failure and loss of the configured resolver after helper cache removal.
 * @evidence contracts/testing.md#independent-expectations Native vm.compileFunction execution supplies the binding oracle; the resolver alias has a literal caller-owned destination independent of bootstrap construction. The running Node's own node:module gives the names an import must see.
 * @evidence contracts/testing.md#distinguishing-cases Sweeps require, module, exports, __filename, __dirname and globalThis declarations, strict filename shadowing and a nested non-hoisted filename; checks configured resolution before and after helper cache removal. The owned module API retains Node's prototype for existing, constructed and derived modules, shared identity, reflected createRequire, cache identity, path, file-URL and file-URL string anchors, the API that a hook serves to a require beside the names it serves to an import, a module that exports all of those names, options.paths identity and native missing-module/invalid-anchor errors without changing Node's original export.
 * @evidence contracts/testing.md#execution-ownership The matching named source-unit entry imports the authored namespace directly; no compiler, consumer installation or product host is started. It restores the exact helper cache entry, the default policy and the loader hooks in finally.
 */
export function test_commonjs_runtime_source_preserves_owned_require_bindings(): void {
  const filename = path.resolve("owned-commonjs-binding.cjs");
  const native = createRequire(import.meta.url);
  const execute = (source: string): unknown => {
    const module = { exports: {} as unknown };
    vm.compileFunction(
      source,
      ["exports", "require", "module", "__filename", "__dirname"],
      { filename },
    )(module.exports, native, module, filename, path.dirname(filename));
    return module.exports;
  };
  const sources = [
    ...["__filename", "__dirname", "globalThis", "module", "exports"].map(
      (binding) => `function ${binding}(){};module.exports=42;`,
    ),
    '"use strict";function __filename(){};module.exports=42;',
    'function require(){return 42;}module.exports=require("owned");',
    "function nested(){function __filename(){};}module.exports=42;",
  ];
  const failures: Error[] = [];
  for (const source of sources) {
    try {
      assert.deepEqual(
        execute(CommonJsRuntimeSource.prepare(source, filename)),
        execute(source),
        source,
      );
    } catch (error) {
      failures.push(new Error(source, { cause: error }));
    }
  }

  const helper = Object.entries(native.cache).find(
    ([, entry]) =>
      entry?.exports?.CommonJsRuntimeSource === CommonJsRuntimeSource,
  );
  assert.ok(helper, "authored helper must be loaded before preparing source");
  const [helperPath, helperModule] = helper;
  const destination = path.resolve("owned-policy-target.ts");
  CommonJsRuntimeSource.configure((resolve, specifier, options) =>
    specifier === "owned-policy" ? destination : resolve(specifier, options),
  );
  try {
    const source = 'module.exports=require.resolve("owned-policy");';
    for (const evicted of [false, true]) {
      try {
        if (evicted) delete native.cache[helperPath];
        assert.equal(
          execute(CommonJsRuntimeSource.prepare(source, filename)),
          destination,
          `configured resolution with helper evicted=${evicted}`,
        );
      } catch (error) {
        failures.push(new Error(`helper evicted=${evicted}`, { cause: error }));
      }
    }
  } finally {
    native.cache[helperPath] = helperModule;
    CommonJsRuntimeSource.configure((resolve, specifier, options) =>
      resolve(specifier, options),
    );
  }
  const calls: Array<{
    filename: string;
    specifier: string;
    options: unknown;
  }> = [];
  CommonJsRuntimeSource.configure((resolve, specifier, options, anchor) => {
    calls.push({ filename: anchor, specifier, options });
    if (specifier === "owned-policy") return destination;
    return resolve(specifier, options);
  }, true);
  try {
    const owned = CommonJsRuntimeSource.create(native, filename);
    const api = owned("node:module") as typeof NativeModule;
    assert.ok(api !== NativeModule, "the module API is Node's own");
    assertIdentical(api, owned("module"), "both names");
    assertIdentical(api.Module, api, "its own member");
    assert.equal(NativeModule.createRequire, createRequire);
    assert.equal(api.isBuiltin, NativeModule.isBuiltin);
    assert.equal(
      Object.getOwnPropertyDescriptor(api, "createRequire")!.value,
      api.createRequire,
    );
    // A real module is an instance of it, and a patched method reaches them all.
    assertIdentical(api.prototype, NativeModule.prototype, "the prototype");
    assert.equal(helperModule instanceof api, true);
    const made = new api("made");
    assert.equal(made.id, "made");
    assertIdentical(
      Object.getPrototypeOf(made),
      NativeModule.prototype,
      "the prototype of a new module",
    );
    class Extended extends api {}
    assert.equal(new Extended("extended") instanceof Extended, true);
    assert.deepEqual(
      owned.resolve.paths("anything"),
      createRequire(filename).resolve.paths("anything"),
    );
    const options = { paths: [path.dirname(filename)] };
    const url = pathToFileURL(filename);
    for (const anchor of [filename, url, url.href]) {
      const scoped = api.createRequire(anchor);
      assert.equal(scoped.resolve("owned-policy", options), destination);
      assert.equal(calls.at(-1)!.filename, filename);
      assert.equal(calls.at(-1)!.options, options);
      assertIdentical(scoped.cache, native.cache, "the module cache");
      assertIdentical(scoped("node:module"), api, "from a new require");
      assert.throws(() => scoped.resolve("owned-missing-module"), {
        code: "MODULE_NOT_FOUND",
      });
    }
    assert.throws(() => api.createRequire("relative.cjs"), {
      code: "ERR_INVALID_ARG_VALUE",
    });
    // The runtime's hooks answer the same request with a served module: a
    // require with the API itself, an import with the names Node's own has. A
    // module that passes those names on keeps its own exports for a require.
    const before = "ttsc:exports-node-api";
    const after = "ttsc:exports-served-api";
    let serving = false;
    const hooks = registerHooks({
      resolve: (specifier, context, next) => {
        if (specifier === before || specifier === after)
          return { shortCircuit: true, url: specifier };
        const url =
          serving && /^(?:node:)?module$/.test(specifier)
            ? CommonJsRuntimeSource.moduleAddress(
                context.parentURL,
                [...context.conditions].includes("require"),
              )
            : undefined;
        return url === undefined
          ? next(specifier, context)
          : { shortCircuit: true, url };
      },
      load: (address, context, next) => {
        const source =
          address === before || address === after
            ? {
                format: "module" as const,
                source: `export * from "node:module"; export * as api from "node:module"; export const extra = 1;`,
              }
            : CommonJsRuntimeSource.moduleSource(address);
        return source === undefined
          ? next(address, context)
          : { shortCircuit: true, ...source };
      },
    });
    const cached = new Set(Object.keys(native.cache));
    try {
      const expected = native(before);
      serving = true;
      assertIdentical(native("module"), api, "the served module");
      assertIdentical(owned("module"), api, "in place of the served one");
      const actual = native(after);
      assert.equal(actual.extra, 1);
      assertIdentical(actual.createRequire, api.createRequire, "an import");
      assertIdentical(actual.api.default, api, "a default import");
      assert.deepEqual(Object.keys(actual), Object.keys(expected));
      assert.deepEqual(Object.keys(actual.api), Object.keys(expected.api));
    } finally {
      hooks.deregister();
      for (const key of Object.keys(native.cache))
        if (!cached.has(key) && key.startsWith("ttsc:"))
          delete native.cache[key];
    }
  } catch (cause) {
    failures.push(
      new Error(
        "owned module API retains anchored resolver and native failures",
        { cause },
      ),
    );
  } finally {
    CommonJsRuntimeSource.configure((resolve, specifier, options) =>
      resolve(specifier, options),
    );
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      "CommonJS bootstrap changed owned behavior",
    );
}

/**
 * Compare two values that reach every loaded module. A failing `assert.equal`
 * would print them, which exhausts the memory of the machine.
 */
function assertIdentical(actual: unknown, expected: unknown, name: string) {
  assert.ok(Object.is(actual, expected), `the module API differs: ${name}`);
}
