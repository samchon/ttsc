import { createRequire, registerHooks } from "node:module";

import { resolveNativePackagePath } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveNativePackagePath";
import { resolveTsconfigExtends } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveTsconfigExtends";
import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";
import {
  assert,
  fs,
  os,
  path,
  readProjectConfig,
} from "../../internal/project-unit";

/**
 * Verifies package config selection keeps the path Node used before realpath.
 *
 * 1. Resolve a package export using its native require condition.
 * 2. On Linux, retarget that export's file alias to a raw byte path. Require
 *    Node's own error for a missing preset, and one line that names the skipped
 *    package, however often it is asked for (samchon/ttsc#3837). Ask in the same
 *    way for a config that Node has no lookup for.
 * 3. Give a file the text of that path. Require lossless qualification to refuse
 *    the alias under ordinary and hook-modified native conditions.
 *
 * @evidence contracts/testing.md#behavioral-verification Uses the normal project reader and Node package exports. Native require selects the declared condition and the lexical proof keeps the non-UTF-8 physical target from being read as another file before inherited options are read.
 * @evidence contracts/testing.md#independent-expectations The native byte target and its valid UTF-8 twin are separately authored. Explicit literals identify the intermediate export and valid result; a different fallback proves which condition selected the file. Release 0.41.2 ended with the same error of Node, without a line.
 * @evidence contracts/testing.md#distinguishing-cases The ordinary export runs everywhere. Linux distinguishes a raw target without a twin, which is skipped, from one with an equal-content UTF-8 twin, which is refused, including when a supported local hook adds the selecting condition after the worker already ran. A resolver error supplied by a hook is preserved, also one with the form of Node's failed lookup.
 * @evidence contracts/testing.md#execution-ownership The unit owns the package tree and all raw entries. The config reader owns its real Node resolver witness and no Go or compiler host runs.
 */
export function test_readprojectconfig_keeps_package_extends_lexical_authority(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-raw-preset-")),
  );
  const preset = path.join(root, "node_modules", "preset");
  const normal = path.join(preset, "ordinary.json");
  const alias = path.join(preset, "raw-primary.json");
  const twin = path.join(preset, "target-\ufffd.json");
  const raw = Buffer.concat([
    Buffer.from(`${preset}/target-`),
    Buffer.from([0xff]),
    Buffer.from(".json"),
  ]);
  const tsconfig = path.join(root, "tsconfig.json");
  const primary = '{"compilerOptions":{"outDir":"primary"}}';
  try {
    fs.mkdirSync(preset, { recursive: true });
    fs.writeFileSync(
      path.join(preset, "package.json"),
      JSON.stringify({
        name: "preset",
        exports: {
          "./settings": {
            require: "./primary.json",
            default: "./ordinary.json",
          },
          "./raw-settings": "./raw-primary.json",
          "./hooked-settings": {
            "ttsc-test-hook": "./raw-primary.json",
            default: "./ordinary.json",
          },
        },
      }),
    );
    fs.writeFileSync(normal, '{"compilerOptions":{"outDir":"ordinary"}}');
    fs.writeFileSync(path.join(preset, "primary.json"), primary);
    fs.writeFileSync(tsconfig, '{"extends":"preset/settings","files":[]}');
    assert.equal(
      readProjectConfig({ cwd: root, tsconfig }).compilerOptions.outDir,
      path.join(preset, "primary"),
    );
    if (process.platform !== "linux") return;

    fs.writeFileSync(raw, primary);
    fs.symlinkSync(raw, alias);
    fs.writeFileSync(tsconfig, '{"extends":"preset/raw-settings","files":[]}');
    assert.equal(fs.readFileSync(alias, "utf8"), primary);
    const refusal = {
      message: `ttsc: extended config has no UTF-8 physical path: ${alias}`,
    };
    // Node keeps what it found, so the lookup without a twin comes first.
    assert.equal(fs.existsSync(twin), false);
    const lines: string[] = [];
    const missing = (from: string, specifier: string): string | undefined => {
      try {
        return resolveTsconfigExtends(
          from,
          specifier,
          undefined,
          undefined,
          (line) => void lines.push(line),
        );
      } catch (error) {
        return (error as NodeJS.ErrnoException).code;
      }
    };
    const skipped = (name: string, location: string): string =>
      `ttsc: skipped package ${name}: its path is no UTF-8 text: ${location}\n`;
    assert.deepEqual(
      [
        missing(tsconfig, "preset/raw-settings"),
        missing(tsconfig, "preset/raw-settings"),
        lines.splice(0),
      ],
      [
        "ERR_PACKAGE_PATH_NOT_EXPORTED",
        "ERR_PACKAGE_PATH_NOT_EXPORTED",
        [skipped("preset", alias)],
      ],
      "a preset at a path without text is not passed over with one line",
    );
    // The compiler reads the config of a folder, which Node cannot be asked for.
    const plain = path.join(root, "node_modules", "plain");
    fs.mkdirSync(path.join(plain, "strict"), { recursive: true });
    fs.writeFileSync(path.join(plain, "package.json"), '{"name":"plain"}');
    fs.symlinkSync(raw, path.join(plain, "strict", "tsconfig.json"));
    assert.deepEqual(
      [missing(tsconfig, "plain/strict"), lines],
      [
        "MODULE_NOT_FOUND",
        [skipped("plain", path.join(plain, "strict", "tsconfig.json"))],
      ],
    );
    fs.writeFileSync(twin, primary);
    assert.throws(() => readProjectConfig({ cwd: root, tsconfig }), refusal);
    if (!RuntimeLoaderCapabilities.requireResolveConsultsHooks()) return;

    let callerError = new Error("caller resolver refused the selection");
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === "preset/raw-settings") throw callerError;
        if (specifier === "preset/hooked-settings")
          return next(specifier, {
            ...context,
            conditions: [...context.conditions, "ttsc-test-hook"],
          });
        return next(specifier, context);
      },
    });
    try {
      fs.writeFileSync(
        tsconfig,
        '{"extends":"preset/hooked-settings","files":[]}',
      );
      assert.throws(() => readProjectConfig({ cwd: root, tsconfig }), {
        message: `ttsc: extended config has no UTF-8 physical path: ${alias}`,
      });
      // The second one has the form of Node's own failed lookup.
      for (const refused of [
        callerError,
        Object.assign(new Error("caller resolver found nothing"), {
          code: "ENOENT",
          path: alias,
          syscall: "lstat",
        }),
      ]) {
        callerError = refused;
        assert.throws(
          () =>
            resolveNativePackagePath(
              createRequire(tsconfig),
              tsconfig,
              "preset/raw-settings",
              "extended config",
            ),
          (error) => error === refused,
        );
      }
    } finally {
      hooks.deregister();
    }
  } finally {
    if (process.platform === "linux" && fs.existsSync(raw)) {
      if (fs.lstatSync(alias, { throwIfNoEntry: false })?.isSymbolicLink())
        fs.unlinkSync(alias);
      fs.unlinkSync(raw);
    }
    fs.rmSync(root, { recursive: true });
  }
}
