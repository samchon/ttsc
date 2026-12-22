import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createConfigLoaderTempDirectory } from "../../../../../packages/lint/src/internal/createConfigLoaderTempDirectory";
import { TestProject } from "../../../../utils/src/TestProject";
import { abandonTempDirectory } from "../../../../utils/src/abandonTempDirectory";

/**
 * Verifies the scratch of a lint config evaluator never lands among the user's
 * files, because it would show up as untracked changes and move directories
 * whose metadata a descriptor has already witnessed.
 *
 * 1. Author a repository with `.git`, an installation and a project, beside an
 *    unmarked project and two directories that belong to neither.
 * 2. Allocate with each kind of system temp, record root and ambient temp, and
 *    compare the parent of the scratch with the one place that may hold it. The
 *    first allocation also removes the scratch of a killed evaluation.
 * 3. Block the last place and require an error that names the variables to set.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the real allocator with every input, its environment included, over real directories and links, and reads the physical parent of each directory it creates.
 * @evidence contracts/testing.md#independent-expectations The authored layout fixes the only acceptable parent of each row, and the repository's directories must keep exactly the entries the test wrote.
 * @evidence contracts/testing.md#distinguishing-cases An outside temp, a sibling and an ancestor inside the repository, a real and a linked identity store, usable and unusable ambient temps, and an unmarked ancestor for an independent and a descriptor evaluation each select a different place.
 * @evidence contracts/testing.md#execution-ownership This utility unit runs in process over directories TestProject owns and starts no evaluator.
 */
export function test_lint_config_scratch_stays_outside_the_users_project(): void {
  const base = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-lint-config-scratch-"),
  );
  const directory = (...names: string[]): string => {
    const location = path.join(base, ...names);
    fs.mkdirSync(location, { recursive: true });
    return location;
  };
  const link = (target: string, location: string): void =>
    fs.symlinkSync(
      target,
      location,
      process.platform === "win32" ? "junction" : "dir",
    );
  const outside = directory("outside");
  const account = directory("account");
  const accountTemp = directory("account", "Temp");

  const repository = directory("repository");
  directory("repository", ".git");
  const sibling = directory("repository", "tmp");
  const packages = directory("repository", "packages");
  const project = directory("repository", "packages", "app");
  const installation = directory("repository", "node_modules");
  const cache = path.join(installation, ".cache", "ttsc", "temp");
  const recorded = directory("recorded");
  const identities = directory("recorded", "identities");
  const linked = directory("linked");
  link(outside, path.join(linked, "identities"));

  const plain = directory("workspace", "plain");
  const workspace = path.dirname(plain);
  const plainModules = directory("workspace", "plain", "node_modules");
  fs.writeFileSync(path.join(plainModules, ".cache"), "blocked");

  const allocate = (props: {
    project?: string;
    temp: string;
    record?: string;
    environment?: NodeJS.ProcessEnv;
  }): string => {
    const owner = props.project ?? project;
    const scratch = createConfigLoaderTempDirectory(
      path.join(owner, "lint.config.ts"),
      props.temp,
      props.record ?? "",
      owner,
      props.environment ?? {},
    );
    fs.rmdirSync(scratch);
    return path.dirname(scratch);
  };
  const repositoryAmbient = {
    LOCALAPPDATA: sibling,
    TEMP: sibling,
    TMP: "tmp",
    TMPDIR: path.join(base, "missing"),
  };

  // A temp outside every project is used as it is, whatever was recorded. What
  // a killed evaluation left there goes.
  abandonTempDirectory("ttsc-lint-cfg-", outside);
  assert.equal(allocate({ temp: outside, record: recorded }), outside);
  assert.deepEqual(fs.readdirSync(outside), []);
  // A temp reached through a link yields its physical path, because the loader
  // resolves its generated imports from there (macOS `/var` is such a link).
  assert.equal(allocate({ temp: path.join(linked, "identities") }), outside);
  // One inside the repository gives way to the installation's private directory.
  assert.equal(allocate({ temp: sibling }), cache);
  assert.equal(allocate({ temp: packages }), cache);
  assert.equal(
    allocate({ temp: sibling, environment: repositoryAmbient }),
    cache,
  );
  // An existing identity store comes first, unless it is only a link.
  assert.equal(allocate({ temp: sibling, record: recorded }), identities);
  assert.equal(allocate({ temp: sibling, record: linked }), cache);
  // An ambient temp of the account is used before the installation.
  assert.equal(
    allocate({
      temp: sibling,
      environment: { ...repositoryAmbient, LOCALAPPDATA: account },
    }),
    accountTemp,
  );

  // Above an unmarked project the system temp serves an independent evaluation
  // only. A descriptor's evaluation would move a directory it has witnessed.
  assert.equal(allocate({ project: plain, temp: workspace }), workspace);
  assert.equal(
    allocate({ project: plain, temp: workspace, record: recorded }),
    identities,
  );
  assert.equal(
    allocate({ project: plain, temp: workspace, record: repository }),
    workspace,
  );
  assert.throws(
    () =>
      allocate({
        project: plain,
        temp: workspace,
        environment: { TTSC_PLUGIN_DESCRIPTOR_LOAD: "1" },
      }),
    /no writable temporary directory on .*; set TEMP, TMP, or TMPDIR/,
  );
  assert.throws(
    () => allocate({ project: plain, temp: plain }),
    /no writable temporary directory on /,
  );

  assert.deepEqual(fs.readdirSync(sibling), []);
  assert.deepEqual(fs.readdirSync(packages), ["app"]);
  assert.deepEqual(fs.readdirSync(project), []);
  assert.deepEqual(fs.readdirSync(plain), ["node_modules"]);
}
