import { TestProject } from "@ttsc/testing";
import path from "node:path";

import { enterScenarioTemporaryParent } from "../../enterScenarioTemporaryParent";

/**
 * Copies a static authored project into a fresh temporary directory.
 *
 * Authored ttsc E2E projects live under `fixtures/ttsc/projects`. The Go source
 * plugin projects belong to the Go package that owns their sources and live
 * under `packages/ttsc/test`, so the lookup names them explicitly instead of
 * guessing from a missing directory.
 */
export namespace ProjectFixtures {
  const PACKAGE_OWNED = new Set(["go-source-plugin"]);

  /**
   * Copy the named project to a tracked temporary directory under `parent`.
   *
   * @evidence contracts/common.md#principled-implementation The copy is the checked-in project byte for byte through the existing directory copier, so scenarios start from authored inputs and only add their own links and edits.
   * @evidence contracts/common.md#clear-and-simple-design One lookup rule selects between the two owners of authored projects. The optional parent controls the copied project's ancestor layout.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No expected output is stored with a project and no name is special-cased beyond the explicit package-owned list.
   * @evidence contracts/common.md#meaningful-documentation Explains the two fixture owners and the explicit list.
   * @evidence contracts/portability.md#os-neutral-implementation Node path joins and the shared copier produce native paths; symbolic links are not part of these projects and scenarios create their own.
   * @evidence contracts/performance.md#efficient-algorithms Visits each fixture file once.
   * @evidence contracts/performance.md#reuse-equivalent-work Copying is required because each scenario mutates or builds inside its own copy; expensive native builds come from the content-keyed shared cache, not from here.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The destination is a tracked temporary directory removed at process exit unless a scenario retains it for a live process through TestProject.
   */
  export function copy(name: string, parent?: string): string {
    const source = PACKAGE_OWNED.has(name)
      ? path.join(TestProject.WORKSPACE_ROOT, "packages", "ttsc", "test", name)
      : path.resolve(
          import.meta.dirname,
          "../../../../fixtures/ttsc/projects",
          name,
        );
    const root = TestProject.tmpdir(`ttsc-${name}-`, parent);
    TestProject.copyDirectory(source, root);
    return root;
  }

  /**
   * Copy the named project outside the checkout, as its own workspace.
   *
   * The suite's temporary parent may lie inside the checkout, whose
   * `pnpm-workspace.yaml` outranks a project's own installation. The default
   * ttsc cache is then the repository's, which an earlier run may have filled. A
   * case that observes its default cache takes its project from here.
   *
   * @evidence contracts/common.md#principled-implementation The copy lies under the scenario parent, which is verified to be outside the checkout, so no repository marker is among its ancestors.
   * @evidence contracts/common.md#clear-and-simple-design The scenario parent owns the placement rule and `copy` owns the lookup; this only joins them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The product resolves its default cache itself; the case selects no cache for it.
   * @evidence contracts/common.md#meaningful-documentation Explains why the usual parent gives a project no cache of its own and which cases need this one.
   * @evidence contracts/portability.md#os-neutral-implementation The scenario parent resolves physically on every platform.
   * @evidence contracts/performance.md#efficient-algorithms One more directory allocation than `copy`.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each case needs a project no other case has built in.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The previous temporary variables return before the call does, and both directories are tracked and removed at process exit.
   */
  export function copyStandalone(name: string): string {
    const restore = enterScenarioTemporaryParent();
    try {
      return copy(name);
    } finally {
      restore();
    }
  }
}
