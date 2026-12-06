import { TestProject, TestUnpluginProject } from "@ttsc/testing";
import fs from "node:fs";
import path from "node:path";

import type { ICacheProjectOptions } from "./ICacheProjectOptions";

/**
 * Materialize the synthetic cache project and its fixture transform plugin.
 *
 * The plugin records every compile to `runLog`, so a scenario counts real
 * whole-project transforms, and `options` shapes the envelope it reports.
 */
export function createCacheProject(options: ICacheProjectOptions): {
  root: string;
  runLog: string;
} {
  // Share one Go fixture build per process; transformTtsc shells out to it.
  TestUnpluginProject.ensureSharedCacheDir();
  const root = TestProject.tmpdir("ttsc-unplugin-cache-project-");
  const runLog = path.join(
    TestProject.tmpdir("ttsc-unplugin-cache-log-"),
    "plugin-runs.log",
  );
  const fileCount = options.fileCount ?? 6;
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  for (let index = 0; index < fileCount; index += 1) {
    fs.writeFileSync(
      path.join(root, "src", `mod${index}.ts`),
      `export const value${index}: string = "PROBE";\n`,
      "utf8",
    );
  }
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ private: true, type: "commonjs" }, null, 2),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "commonjs",
          strict: true,
          rootDir: "src",
          outDir: "dist",
          // Options live at the plugin-entry top level: the protocol forwards
          // the whole entry as the plugin's config object.
          plugins: [
            {
              transform: "./plugin.cjs",
              name: "cache-probe",
              fixtureProtocol: "cache",
              runLog,
              graphFanout: options.graphFanout ?? 0,
              transformDelayMs: options.transformDelayMs ?? 0,
            },
          ],
        },
        include: ["src"],
      },
      null,
      2,
    ),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "plugin.cjs"),
    [
      "",
      "module.exports = (context) => {",
      "  return {",
      '    name: context.plugin.name ?? "cache-probe",',
      `    source: ${JSON.stringify(TestUnpluginProject.sharedNativeFixtureSource())},`,
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8",
  );
  const graphFanout = options.graphFanout ?? 0;
  for (let index = 0; index < graphFanout; index += 1) {
    // The graph envelope's external targets must exist: the store-time
    // snapshot hashes every recorded external input.
    const depDir = path.join(root, "node_modules", `dep${index}`);
    fs.mkdirSync(depDir, { recursive: true });
    fs.writeFileSync(
      path.join(depDir, "index.d.ts"),
      `export declare const dep${index}: number;\n`,
      "utf8",
    );
  }
  return { root, runLog };
}
