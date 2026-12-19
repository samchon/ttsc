import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import type { InstalledSdk } from "./InstalledSdk";

/**
 * Verifies the packed compiler checks and emits through each project's target.
 *
 * 1. Compare the selected compiler with the project's installed dependency, and
 *    require the launcher to report that compiler's version from the probe
 *    directory.
 * 2. Initialize missing config, preserve authored config and inspect it.
 * 3. Reject invalid source, then correct and execute the emitted JavaScript.
 * 4. Select the configuration of the same positional entry through a real response
 *    file.
 *
 * @evidence contracts/testing.md#behavioral-verification The packed resolver selects each project's compiler path. The launcher preserves config bytes, reports TS2322, prints raw config, emits runnable CommonJS and forwards a response-file-selected positional request. The published entry resolves its rewritten relative import in Node.
 * @evidence contracts/testing.md#independent-expectations The direct installed manifest and platform dependency supply expected paths. Authored config bytes survive init. A literal string-to-number assignment requires TS2322, and the rewritten import must print the authored 42. The original helper timestamp must survive positional emission.
 * @evidence contracts/testing.md#distinguishing-cases The 7.0 dependency and 7.1 alias own different physical native compilers, and each probe directory must report its own line's version. Absent versus existing config, disabled versus enabled terminal guard, invalid versus repaired source and whole-project versus response-file positional publication each have separate observations.
 * @evidence contracts/testing.md#execution-ownership The packaging.compiler-outputs callback passes its installed SDK and both selected leaves. Each direct child settles before the next assertion or edit.
 * @evidence contracts/e2e.md#necessary-boundary The packed launcher and project-local npm packages determine which native compiler handles the real request. A source resolver test can check selection policy without observing this installed connection.
 * @evidence contracts/e2e.md#shared-execution The two prepared compiler leaves and one packed CLI supply every command. Each argument contrast is a separate terminal request. Only the positional entry is replaced after the repaired whole-project emit, whose helper product supplies the runtime import.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each probe owns a child directory under its target project. The invalid file produces no output, and the repaired file supplies the sole execution output before the SDK owner removes the installation.
 * @evidence contracts/e2e.md#preserved-coverage Native init, terminal showConfig authority, failure publication, response-file input and rewritten relative import execution move to this packed probe. Other compiler layouts, options, timing and provenance remain tracked in the migration inventory.
 */
export function verifyInstalledCompilerOutputs(
  sdk: InstalledSdk.Workspace,
  projects: Readonly<Record<"direct" | "7.1", string>>,
): void {
  const { resolveTsgo } = sdk.fromSdk(
    path.join(sdk.sdk, "lib/compiler/internal/resolveTsgo.js"),
  ) as typeof import("../../../../packages/ttsc/lib/compiler/internal/resolveTsgo");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        ![
          "NODE_PATH",
          "NODE_OPTIONS",
          "TTSC_BINARY",
          "TTSC_TSGO_BINARY",
        ].includes(key.toUpperCase()),
    ),
  );
  for (const line of ["direct", "7.1"] as const) {
    const project = projects[line];
    const anchor = line === "direct" ? sdk.root : project;
    const name = line === "direct" ? "typescript" : "@typescript/native";
    const manifest = fs.realpathSync.native(
      path.join(anchor, "node_modules", name, "package.json"),
    );
    const platform = createRequire(manifest).resolve(
      `@typescript/typescript-${sdk.target}/package.json`,
    );
    const executable = path.join(
      path.dirname(platform),
      "lib",
      `tsc${sdk.suffix}`,
    );
    const selected = resolveTsgo({ cwd: project, env: {} });
    assert.equal(fs.realpathSync.native(selected.packageJson), manifest);
    assert.equal(
      fs.realpathSync.native(selected.binary),
      fs.realpathSync.native(executable),
    );

    // An absent init probe belongs outside the configured dual-target leaves.
    const cwd = path.join(line === "direct" ? sdk.root : project, "emit-probe");
    fs.mkdirSync(cwd);
    const config = path.join(cwd, "tsconfig.json");
    const file = path.join(cwd, "main.cts");
    const output = path.join(cwd, "dist", "main.cjs");
    const run = (command: string, args: string[]) => {
      const result = E2eProcessTrace.spawnSync(
        process.execPath,
        [command, ...args],
        {
          cwd,
          env,
          encoding: "utf8",
          windowsHide: true,
        },
      );
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.notEqual(result.status, null);
      return result;
    };
    const cli = (...args: string[]) => run(sdk.installedTtsc, args);
    // The launcher asks the compiler it selects from this directory for its
    // version, so the reply names the line that runs every request below.
    const version = (
      JSON.parse(fs.readFileSync(platform, "utf8")) as { version: string }
    ).version;
    const reported = cli("--version");
    assert.equal(reported.status, 0, reported.stdout + reported.stderr);
    assert.ok(
      reported.stdout.includes(`(Version ${version})`),
      `${line} probe reported ${reported.stdout}`,
    );
    if (line === "direct") {
      const initialized = cli("--init");
      assert.equal(
        initialized.status,
        0,
        initialized.stdout + initialized.stderr,
      );
      assert.ok(fs.statSync(config).isFile());
    }
    const authored = JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        outDir: "dist",
        rewriteRelativeImportExtensions: true,
        strict: true,
        types: [],
      },
      files: ["main.cts", "helper.cts"],
    });
    fs.writeFileSync(config, authored);
    if (line === "direct") {
      const untouched = cli("--init");
      assert.equal(untouched.status, 0, untouched.stdout + untouched.stderr);
      assert.equal(fs.readFileSync(config, "utf8"), authored);
    }

    fs.writeFileSync(
      path.join(cwd, "helper.cts"),
      "export const answer = 42;\n",
    );
    fs.writeFileSync(
      file,
      'const result: number = "wrong";\nconsole.log(result);\n',
    );
    const checked = cli("--noEmit");
    assert.notEqual(checked.status, 0, checked.stdout + checked.stderr);
    assert.match(checked.stdout + checked.stderr, /\bTS2322\b/);
    assert.equal(fs.existsSync(output), false);
    const rejected = cli("--showConfig", "false");
    assert.notEqual(
      rejected.status,
      0,
      `TypeScript ${line} must reject the authored type error`,
    );
    assert.match(rejected.stdout + rejected.stderr, /\bTS2322\b/);
    assert.equal(fs.existsSync(output), false);
    const shown = cli("--showConfig", "false", "--showconfig", "true");
    assert.equal(shown.status, 0, shown.stdout + shown.stderr);
    assert.equal(shown.stderr, "");
    const printed = JSON.parse(shown.stdout) as {
      compilerOptions: Record<string, unknown>;
    };
    assert.equal(printed.compilerOptions.rewriteRelativeImportExtensions, true);
    assert.equal(
      Object.hasOwn(printed.compilerOptions, "noEmitOnError"),
      false,
    );
    assert.equal(fs.existsSync(output), false);
    fs.writeFileSync(
      file,
      'import { answer } from "./helper.cts";\nconsole.log(answer);\n',
    );
    const built = cli("--emit");
    assert.equal(built.status, 0, built.stdout + built.stderr);
    const executed = run(output, []);
    assert.equal(executed.status, 0, executed.stdout + executed.stderr);
    assert.equal(executed.stdout.trim(), "42");

    const companion = path.join(cwd, "dist", "helper.cjs");
    const old = new Date(Date.UTC(2001, 0, 1));
    fs.utimesSync(companion, old, old);
    fs.unlinkSync(output);
    fs.writeFileSync(path.join(cwd, "entry.rsp"), "-p tsconfig.json\n");
    const positional = cli(
      "-p",
      "absent.json",
      "@entry.rsp",
      "--verbose",
      "main.cts",
    );
    assert.equal(positional.status, 0, positional.stdout + positional.stderr);
    assert.match(positional.stdout, /dist[/\\]main\.cjs/);
    assert.equal(fs.statSync(companion).mtime.getUTCFullYear(), 2001);
    assert.equal(fs.existsSync(path.join(cwd, "main.cjs")), false);
    const copied = run(output, []);
    assert.equal(copied.status, 0, copied.stdout + copied.stderr);
    assert.equal(copied.stdout.trim(), "42");
  }
}
