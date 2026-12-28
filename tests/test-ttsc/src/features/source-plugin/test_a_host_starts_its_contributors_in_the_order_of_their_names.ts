import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies that a build links its contributors in the order of their names,
 * because the key of the binary does not say in which order they were given.
 *
 * 1. Build with two contributors.
 * 2. Build with the same two in the reverse order, into another cache.
 *
 * @evidence contracts/testing.md#behavioral-verification buildSourcePlugin composes the real workspace, and the authored build returns the imports it finds there.
 * @evidence contracts/testing.md#independent-expectations Go runs the init functions of imports in their order, and the names decide which one is first.
 * @evidence contracts/testing.md#distinguishing-cases Both builds hold the same contributors and differ in the order of the list alone.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers through the launch owner of the product. That both orders have one key belongs to test_computecachekey_follows_the_content_of_every_source.
 */
export function test_a_host_starts_its_contributors_in_the_order_of_their_names(): void {
  const fixture = new SourceBuildFixture();
  TestProject.writeFiles(fixture.root, {
    "alpha/alpha.go": "package alpha\n",
    "zeta/zeta.go": "package zeta\n",
  });
  fixture.go.reply = ({ args, cwd }) => {
    if (args[0] !== "build") return undefined;
    fs.copyFileSync(
      path.join(cwd, "ttsc_contributions.go"),
      path.join(cwd, args[args.indexOf("-o") + 1]!),
    );
    return {};
  };
  const imports = (...names: string[]): string =>
    fs.readFileSync(
      fixture.build({
        cacheDir: path.join(fixture.root, names.join("-")),
        contributors: names.map((name) => ({
          name,
          source: path.join(fixture.root, name),
        })),
      }),
      "utf8",
    );

  // 1.
  const ordered = imports("alpha", "zeta");
  assert.match(ordered, /contrib\/alpha"\n\t_ ".*contrib\/zeta"\n/);

  // 2.
  assert.equal(imports("zeta", "alpha"), ordered);
}
