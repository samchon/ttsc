import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { E2eProcessTrace } from "../../../../../utils/src/E2eProcessTrace";

const { spawnSync } = E2eProcessTrace;

/**
 * Verifies exit preserves the original owned root after explicit retention.
 *
 * An unresolved descendant may still read fixture inputs. The owning process
 * must transfer only its actual allocation out of exit cleanup, without
 * granting that authority to foreign paths or another spelling of the root.
 * This fixture declares uncertainty; it does not fabricate a native orphan.
 *
 * 1. Allocate a tracked root in a real Node child and write distinctive bytes.
 * 2. Reject untracked, aliased, linked, removed and replaced allocation requests.
 * 3. Retain the original root, and a root allocated through a linked parent by its
 *    physical spelling, then join the child process.
 * 4. Assert identical directory identity and bytes, then remove the parent
 *    fixture.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual TestProject allocation and retention in a child that really exits; the parent checks surviving native directory identity and literal input bytes rather than a cleanup flag.
 * @evidence contracts/testing.md#independent-expectations The explicit retention contract requires the same originally allocated directory to survive exit. Foreign and retired paths lack allocation authority, and a different path spelling cannot transfer ownership. The physical spelling recorded at allocation names that same allocation, so it must retain the root and its bytes.
 * @evidence contracts/testing.md#distinguishing-cases Checks retained allocation, tracked ancestor protection, idempotent retention, retention of a linked-parent allocation by its recorded physical spelling, and refusal of untracked, trailing-separator alias, native directory link, removed and physically replaced roots; refused replacement occupants and the link target must survive child exit. The normal-release companion checks cleanup without retention.
 * @evidence contracts/testing.md#execution-ownership Focused lifecycle verification invokes this named API export directly across a real Node exit boundary. Evidence selects the function, but the shared boundary DAG does not discover this legacy API feature file.
 * @evidence contracts/e2e.md#necessary-boundary The owning process exits before the parent reads retained inputs. A mocked exit callback or a direct cleanup call cannot detect erroneous automatic release at real process termination.
 * @evidence contracts/e2e.md#shared-execution One Node child exercises all retention distinctions using the authored helper. No SDK installation, Go producer or product host is started.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity All allocations and deliberately untracked sentinel roots are below the parent-owned outer fixture. After successful unsignalled child termination the parent reclaims that outer fixture, including its sentinel roots; it removes no root outside that authority. Retention does not certify descendant closure. Body and cleanup failures are both retained.
 * @evidence contracts/e2e.md#preserved-coverage Preserves the original exact retained identity/bytes, ancestor/idempotence/refusal and foreign/link/replaced-occupant survival oracles. Declared uncertainty is not an observed native descendant; normal tracked release remains in the companion. Body and cleanup causes are retained without replacing compiler/process tests.
 */
export const test_testproject_exit_retains_owned_roots_with_unknown_descendants =
  () => {
    const outer = TestProject.tmpdir("ttsc-exit-cleanup-retained-");
    const failures: unknown[] = [];
    try {
      const helper = pathToFileURL(
        path.join(TestProject.TEST_PACKAGE_ROOT, "src", "TestProject.ts"),
      ).href;
      const child = spawnSync(
        process.execPath,
        [
          "--experimental-strip-types",
          "--import",
          pathToFileURL(
            path.join(
              TestProject.WORKSPACE_ROOT,
              "config",
              "register-typescript-loader.mjs",
            ),
          ).href,
          "--input-type=module",
          "-e",
          [
            "import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';",
            `const { TestProject } = await import(${JSON.stringify(helper)});`,
            `const outer = ${JSON.stringify(outer)};`,
            "const parent = TestProject.tmpdir('parent-', outer);",
            "const root = TestProject.tmpdir('child-', parent);",
            "fs.writeFileSync(path.join(root, 'input.txt'), 'retained input');",
            "const original = fs.lstatSync(root, { bigint: true });",
            "const foreign = fs.mkdtempSync(path.join(outer, 'foreign-'));",
            "fs.writeFileSync(path.join(foreign, 'sentinel.txt'), 'untracked input');",
            "assert.throws(() => TestProject.retainTemporaryDirectory(foreign, 'unknown'), /owned allocation/);",
            "assert.throws(() => TestProject.retainTemporaryDirectory(root + path.sep, 'unknown'), /owned allocation/);",
            "const removed = TestProject.tmpdir('removed-', outer); fs.rmdirSync(removed);",
            "assert.throws(() => TestProject.retainTemporaryDirectory(removed, 'unknown'), /ENOENT/);",
            "const lstatSync = fs.lstatSync;",
            "let originalNumberStat;",
            "fs.lstatSync = (location, options) => {",
            "  const stat = lstatSync(location, options);",
            "  if (!options?.bigint && path.basename(location).startsWith('replaced-')) {",
            "    originalNumberStat ??= stat;",
            "    return originalNumberStat;",
            "  }",
            "  return stat;",
            "};",
            "let replaced;",
            "try {",
            "  replaced = TestProject.tmpdir('replaced-', outer);",
            "  fs.renameSync(replaced, replaced + '-original'); fs.mkdirSync(replaced);",
            "  assert.throws(() => TestProject.retainTemporaryDirectory(replaced, 'unknown'), /identity changed/);",
            "} finally { fs.lstatSync = lstatSync; }",
            "const linked = TestProject.tmpdir('linked-', outer); fs.renameSync(linked, linked + '-original');",
            "fs.symlinkSync(foreign, linked, process.platform === 'win32' ? 'junction' : 'dir');",
            "assert.throws(() => TestProject.retainTemporaryDirectory(linked, 'unknown'), /aliased or linked/);",
            "TestProject.retainTemporaryDirectory(root, 'descendant completion is unknown');",
            "TestProject.retainTemporaryDirectory(root, 'still unknown');",
            "const target = fs.mkdtempSync(path.join(outer, 'target-'));",
            "fs.symlinkSync(target, path.join(outer, 'via'), process.platform === 'win32' ? 'junction' : 'dir');",
            "const aliased = TestProject.tmpdir('aliased-', path.join(outer, 'via'));",
            "fs.writeFileSync(path.join(aliased, 'input.txt'), 'physical input');",
            "TestProject.retainTemporaryDirectory(fs.realpathSync.native(aliased), 'retained by physical spelling');",
            "console.log(JSON.stringify({ parent: path.basename(parent), name: path.basename(root), replaced: path.basename(replaced), foreign: path.basename(foreign), linked: path.basename(linked), target: path.basename(target), aliased: path.basename(aliased), dev: String(original.dev), ino: String(original.ino), birthtimeNs: String(original.birthtimeNs) }));",
          ].join("\n"),
        ],
        {
          cwd: TestProject.WORKSPACE_ROOT,
          encoding: "utf8",
          windowsHide: true,
        },
      );
      assert.ifError(child.error);
      assert.equal(child.signal, null);
      assert.equal(child.status, 0, child.stderr);
      const record = JSON.parse(child.stdout.trim()) as {
        parent: string;
        name: string;
        replaced: string;
        foreign: string;
        linked: string;
        target: string;
        aliased: string;
        dev: string;
        ino: string;
        birthtimeNs: string;
      };
      assert.match(record.name, /^child-[A-Za-z0-9]+$/);
      assert.match(record.parent, /^parent-[A-Za-z0-9]+$/);
      assert.match(record.replaced, /^replaced-[A-Za-z0-9]+$/);
      assert.match(record.foreign, /^foreign-[A-Za-z0-9]+$/);
      assert.match(record.linked, /^linked-[A-Za-z0-9]+$/);
      assert.match(record.aliased, /^aliased-[A-Za-z0-9]+$/);
      const root = path.join(outer, record.parent, record.name);
      const actual = fs.lstatSync(root, { bigint: true });
      assert.equal(actual.isDirectory(), true);
      assert.equal(actual.isSymbolicLink(), false);
      assert.equal(String(actual.dev), record.dev);
      assert.equal(String(actual.ino), record.ino);
      assert.equal(String(actual.birthtimeNs), record.birthtimeNs);
      assert.equal(
        fs.readFileSync(path.join(root, "input.txt"), "utf8"),
        "retained input",
      );
      assert.equal(
        fs.lstatSync(path.join(outer, record.replaced)).isDirectory(),
        true,
        "a refused replaced allocation cannot become exit-cleanup authority",
      );
      assert.equal(
        fs.lstatSync(path.join(outer, record.linked)).isSymbolicLink(),
        true,
      );
      assert.equal(
        fs.readFileSync(
          path.join(outer, record.foreign, "sentinel.txt"),
          "utf8",
        ),
        "untracked input",
      );
      assert.equal(
        fs.readFileSync(
          path.join(outer, record.target, record.aliased, "input.txt"),
          "utf8",
        ),
        "physical input",
        "the recorded physical spelling retains the allocation it names",
      );
    } catch (error) {
      failures.push(error);
    } finally {
      try {
        for (const entry of fs.readdirSync(outer, { withFileTypes: true }))
          if (entry.isSymbolicLink())
            fs.unlinkSync(path.join(outer, entry.name));
        fs.rmSync(outer, { recursive: true });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "TestProject exit fixture failed");
  };
