import { TestProject } from "@ttsc/testing";
import path from "node:path";

import { standaloneParent } from "../../standaloneParent";

/**
 * Places a project in a fresh temporary directory outside the checkout.
 *
 * Inside the checkout a project takes the repository's default ttsc cache,
 * which an earlier run may have filled. A case that states something about its
 * first build, its reuse or its cache takes its project from here, so it cannot
 * observe the repository's.
 *
 * Authored ttsc E2E projects live under `fixtures/ttsc/projects`. The Go source
 * plugin projects belong to the Go package that owns their sources and live
 * under `packages/ttsc/test`, so the lookup names them explicitly instead of
 * guessing from a missing directory.
 */
export namespace ProjectFixtures {
  const PACKAGE_OWNED = new Set(["go-source-plugin"]);

  /**
   * Copy the named project to a tracked directory of its own, or below `parent`
   * for a project nested in another one.
   *
   * @evidence contracts/common.md#principled-implementation The copy is the checked-in project byte for byte through the existing directory copier, so scenarios start from authored inputs and only add their own links and edits. The standalone parent has no repository marker among its ancestors.
   * @evidence contracts/common.md#clear-and-simple-design One lookup rule selects between the two owners of authored projects, and the place follows from whether the caller nests the project.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No expected output is stored with a project and no name is special-cased beyond the explicit package-owned list. The product resolves its default cache itself.
   * @evidence contracts/common.md#meaningful-documentation Explains the two fixture owners, the explicit list and the place.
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
    const root = TestProject.tmpdir(
      `ttsc-${name}-`,
      parent ?? standaloneParent(),
    );
    TestProject.copyDirectory(source, root);
    return root;
  }

  /**
   * Write `files` as a project in a tracked directory of its own.
   *
   * @evidence contracts/common.md#principled-implementation The caller's relative file map is written through the existing materializer below a directory without a repository marker among its ancestors.
   * @evidence contracts/common.md#clear-and-simple-design It joins the place this namespace owns with the shared writer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The files are the caller's own inputs, written as supplied.
   * @evidence contracts/common.md#meaningful-documentation The namespace explains the place both functions share.
   * @evidence contracts/portability.md#os-neutral-implementation The shared writer builds native paths from the relative names.
   * @evidence contracts/performance.md#efficient-algorithms Writes each file once.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each case needs a project no other case has built in.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The directory is tracked and removed at process exit unless a scenario retains it through TestProject.
   */
  export function create(files: Record<string, string>): string {
    const root = TestProject.tmpdir("ttsc-project-", standaloneParent());
    TestProject.writeFiles(root, files);
    return root;
  }
}
