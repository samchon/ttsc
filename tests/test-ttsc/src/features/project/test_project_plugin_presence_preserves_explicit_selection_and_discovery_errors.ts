import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { ProjectPluginEntries } from "../../../../../packages/ttsc/src/plugin/internal/load/ProjectPluginEntries";
import { hasProjectPluginEntries } from "../../../../../packages/ttsc/src/plugin/internal/load/hasProjectPluginEntries";
import type { ITtscProjectPluginConfig } from "../../../../../packages/ttsc/src/structures/ITtscProjectPluginConfig";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies explicit plugin selection and current discovery preserve presence.
 *
 * A malformed automatic marker distinguishes bypassing discovery from hiding
 * its error. Presence resolves metadata but must not evaluate a descriptor.
 * Full project records come from the actual owned config reader.
 *
 * 1. Require false, empty and all-disabled explicit inputs to remain absent, and
 *    mixed or implicitly enabled inputs to remain present.
 * 2. Resolve omitted inputs from configured and automatic entries, including
 *    ordinary absence and disabled automatic markers. Require malformed
 *    automatic markers to throw their literal diagnostics.
 * 3. Leave out a tsconfig entry of the language service, and keep every other one,
 *    beside a declared plugin and beside a manifest that is no object.
 * 4. Retain one default automatic strip entry from an own or ancestor manifest; a
 *    configured entry for that package replaces it and preserves configFile.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual hasProjectPluginEntries export consumes full readProjectConfig results and native temporary manifests. Explicit selections bypass an automatic marker that throws when omitted; configured and discovered enabled entries return true without descriptor execution, and malformed discovered markers remain errors.
 * @evidence contracts/testing.md#independent-expectations Literal false/true outcomes follow explicit disable, enabled-not-false selection and declared automatic marker semantics. Literal attributed marker diagnostics distinguish resolver errors from fabricated absence. Authored package manifests define the exact sole automatic entry without configFile and the sole configured entry retaining custom configFile; no descriptor is evaluated to derive these expectations.
 * @evidence contracts/testing.md#distinguishing-cases Covers explicit false, empty, all-disabled, mixed false/true and missing enabled; omitted empty, configured, automatic enabled and automatic disabled populations; null marker and empty transform refusals. A descriptor file throws if evaluated, so accepted discovery distinguishes metadata presence from descriptor loading. Independent rows retain named failures.
 * @evidence contracts/testing.md#execution-ownership A selectable direct source unit uses owned temporary config and package files without installation, compiler, native build, descriptor evaluation or product host. readProjectConfig supplies the supported complete project DTO; no synthetic cast, foreign patch or new API seam is used.
 */
export function test_project_plugin_presence_preserves_explicit_selection_and_discovery_errors(): void {
  const failures: Error[] = [];
  const cases: {
    name: string;
    configured?: ITtscProjectPluginConfig[];
    explicit?: readonly ITtscProjectPluginConfig[] | false;
    marker?: { plugin: unknown };
    expected?: boolean;
    error?: string;
  }[] = [
    {
      name: "explicit false bypasses malformed discovery",
      explicit: false,
      marker: { plugin: null },
      expected: false,
    },
    {
      name: "explicit empty bypasses malformed discovery",
      explicit: [],
      marker: { plugin: null },
      expected: false,
    },
    {
      name: "all explicit entries disabled",
      explicit: [{ enabled: false }, { enabled: false }],
      marker: { plugin: null },
      expected: false,
    },
    {
      name: "mixed explicit entries enabled",
      explicit: [{ enabled: false }, { enabled: true }],
      marker: { plugin: null },
      expected: true,
    },
    {
      name: "omitted enabled is present",
      explicit: [{ enabled: false }, {}],
      marker: { plugin: null },
      expected: true,
    },
    { name: "omitted entries and no declarations", expected: false },
    {
      name: "omitted entries retain configured presence",
      configured: [
        { transform: "./descriptor.cjs", enabled: false },
        { transform: "./descriptor.cjs" },
      ],
      expected: true,
    },
    {
      name: "a language service plugin alone is not an entry",
      configured: [{ name: "next" }],
      expected: false,
    },
    {
      name: "an explicit list is ttsc's own",
      explicit: [{ name: "next" }],
      expected: true,
    },
    {
      name: "omitted entries discover an enabled marker",
      marker: { plugin: { transform: "./descriptor.cjs" } },
      expected: true,
    },
    {
      name: "omitted entries ignore a disabled marker",
      marker: { plugin: { transform: "./descriptor.cjs", enabled: false } },
      expected: false,
    },
    {
      name: "malformed automatic marker remains an error",
      marker: { plugin: null },
      error:
        'ttsc: package "owned-plugin" declares invalid "ttsc.plugin"; expected an object',
    },
    {
      name: "empty automatic transform remains an error",
      marker: { plugin: { transform: "" } },
      error:
        'ttsc: package "owned-plugin" declares invalid "ttsc.plugin.transform"; expected a non-empty string',
    },
  ];
  for (const scenario of cases) {
    try {
      const root = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-plugin-presence-"),
      );
      const config = path.join(root, "tsconfig.json");
      fs.writeFileSync(
        config,
        JSON.stringify({
          compilerOptions: { plugins: scenario.configured ?? [] },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(root, "descriptor.cjs"),
        'throw new Error("presence evaluated the configured descriptor");\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(root, "package.json"),
        JSON.stringify({
          name: "owned-consumer",
          private: true,
          dependencies:
            scenario.marker === undefined ? {} : { "owned-plugin": "1.0.0" },
        }),
        "utf8",
      );
      if (scenario.marker !== undefined) {
        const dependency = path.join(root, "node_modules", "owned-plugin");
        fs.mkdirSync(dependency, { recursive: true });
        fs.writeFileSync(
          path.join(dependency, "package.json"),
          JSON.stringify({ name: "owned-plugin", ttsc: scenario.marker }),
          "utf8",
        );
        fs.writeFileSync(
          path.join(dependency, "descriptor.cjs"),
          'throw new Error("presence evaluated the automatic descriptor");\n',
          "utf8",
        );
      }
      const project = readProjectConfig({ cwd: root, tsconfig: config });
      if (scenario.error !== undefined) {
        assert.throws(
          () => hasProjectPluginEntries(project),
          { message: scenario.error },
          scenario.name,
        );
      } else {
        assert.equal(
          hasProjectPluginEntries(project, scenario.explicit),
          scenario.expected,
          scenario.name,
        );
      }
    } catch (error) {
      failures.push(new Error(scenario.name, { cause: error }));
    }
  }
  try {
    // The bases follow their own entries past the one that is left out, and a
    // malformed entry stays for the loader to report (samchon/ttsc#2871).
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-plugin-language-service-"),
    );
    const kept: ITtscProjectPluginConfig[] = [
      { transform: "./descriptor.cjs", name: "both" },
      {},
      { name: "" },
      { name: "empty", transform: "" },
      { name: "null", transform: null as unknown as string },
    ];
    const config = path.join(root, "tsconfig.json");
    fs.writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: { plugins: [{ name: "next" }, ...kept] },
      }),
    );
    const configured = kept.map((entry) => ({ baseDir: root, config: entry }));
    const resolve = () =>
      ProjectPluginEntries.resolvePluginEntries(
        readProjectConfig({ tsconfig: config }),
      );
    assert.deepEqual(resolve(), configured);
    // A malformed entry names no plugin, so it hides no declared one. A
    // manifest that is no object declares none.
    const dependency = path.join(root, "node_modules", "owned-plugin");
    const automatic = { transform: "./descriptor.cjs" };
    TestProject.writeFiles(root, {
      "package.json": JSON.stringify({
        dependencies: { "owned-plugin": "1.0.0" },
      }),
      "node_modules/owned-plugin/descriptor.cjs": "",
      "node_modules/owned-plugin/package.json": JSON.stringify({
        name: "owned-plugin",
        ttsc: { plugin: automatic },
      }),
    });
    assert.deepEqual(resolve(), [
      ...configured,
      { baseDir: dependency, config: automatic },
    ]);
    fs.writeFileSync(path.join(root, "package.json"), '["owned-plugin"]');
    assert.deepEqual(resolve(), configured);
  } catch (error) {
    failures.push(new Error("language service entries", { cause: error }));
  }
  for (const packageLocation of ["own", "ancestor"] as const) {
    const workspace = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-plugin-package-selection-"),
    );
    try {
      const projectRoot = path.join(workspace, "app");
      fs.mkdirSync(projectRoot);
      const packageRoot = packageLocation === "own" ? projectRoot : workspace;
      const dependency = path.join(
        packageRoot,
        "node_modules",
        "@ttsc",
        "strip",
      );
      fs.mkdirSync(dependency, { recursive: true });
      fs.writeFileSync(
        path.join(packageRoot, "package.json"),
        JSON.stringify({
          name: "owned-consumer",
          dependencies: { "@ttsc/strip": "1.0.0" },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dependency, "package.json"),
        JSON.stringify({
          name: "@ttsc/strip",
          main: "descriptor.cjs",
          ttsc: { plugin: { transform: "./descriptor.cjs" } },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dependency, "descriptor.cjs"),
        'throw new Error("selection must not evaluate strip");\n',
        "utf8",
      );
      const config = path.join(projectRoot, "tsconfig.json");
      fs.writeFileSync(config, "{}\n", "utf8");
      const automatic = ProjectPluginEntries.resolvePluginEntries(
        readProjectConfig({ tsconfig: config }),
      );
      assert.deepEqual(automatic, [
        { baseDir: dependency, config: { transform: "./descriptor.cjs" } },
      ]);
      assert.equal(Object.hasOwn(automatic[0]!.config, "configFile"), false);
      const configured = {
        transform: "@ttsc/strip",
        configFile: "custom-strip.json",
      };
      fs.writeFileSync(
        config,
        JSON.stringify({ compilerOptions: { plugins: [configured] } }),
        "utf8",
      );
      assert.deepEqual(
        ProjectPluginEntries.resolvePluginEntries(
          readProjectConfig({ tsconfig: config }),
        ),
        [{ baseDir: projectRoot, config: configured }],
        `${packageLocation} automatic marker must not duplicate configured strip`,
      );
    } catch (error) {
      failures.push(
        new Error(
          `${packageLocation} package default and configured precedence`,
          { cause: error },
        ),
      );
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "project plugin presence scenarios failed",
    );
}
