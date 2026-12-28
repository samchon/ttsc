import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies how often a build whose toolchain Go may choose checks the files of
 * its SDK before it compiles.
 *
 * An SDK holds some ten thousand files. A new key validates the generated
 * workspace and checks it again when the build takes its lock. The publication
 * of the workspace's answer once added a third check of every file
 * (samchon/ttsc#3264).
 *
 * 1. Count the checks between the preparation of a workspace and its build.
 * 2. Add files to the SDK and count again. Each adds two.
 *
 * @evidence contracts/testing.md#behavioral-verification buildSourcePlugin runs whole on real files, and the product's own count of observations is read where Go is asked.
 * @evidence contracts/testing.md#independent-expectations One check qualifies the workspace and one guards the build, so each new file adds exactly two.
 * @evidence contracts/testing.md#distinguishing-cases Both counts start with a new key and differ in the number of SDK files alone, so checks that do not grow with the SDK cancel out.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers through the launch owner of the product. When a workspace is asked at all belongs to test_a_build_under_automatic_toolchains_asks_its_workspace_once.
 */
export function test_a_new_build_checks_each_sdk_file_twice(): void {
  const fixture = new SourceBuildFixture();
  const { GOTOOLCHAIN: _, ...env } = fixture.env;
  const { reply } = fixture.go;
  const measure = (): number => {
    let start: number | undefined;
    let checks: number | undefined;
    fixture.go.reply = (command) => {
      if (command.args[0] === "work")
        start = PluginBuildEnvironmentWitness.observations();
      if (command.args[0] === "build") {
        assert.ok(start !== undefined, "the workspace is asked first");
        checks = PluginBuildEnvironmentWitness.observations() - start;
      }
      return reply(command);
    };
    fs.appendFileSync(path.join(fixture.source, "main.go"), "// new key\n");
    AuthoredGoTool.settle();
    const before = fixture.builds;
    fixture.build({ env });
    assert.equal(fixture.builds - before, 1);
    assert.ok(checks !== undefined);
    return checks;
  };

  // 1.
  const small = measure();

  // 2.
  const files = 64;
  for (let i = 0; i < files; ++i)
    fs.writeFileSync(
      path.join(fixture.go.sdk, "src/runtime", `x${i}.go`),
      "package x",
    );
  assert.equal(
    measure() - small,
    2 * files,
    "repeated SDK observations before go build",
  );
}
