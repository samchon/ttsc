import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";
import { ArtifactInputs } from "../../../../packages/graph/src/model/ArtifactInputs";
import type { IArtifactInputs } from "../../../../packages/graph/src/model/IArtifactInputs";
import type { IPublishedArtifacts } from "../../../../packages/graph/src/model/IPublishedArtifacts";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the published artifact answer goes stale on the edits that move it,
 * and only on those.
 *
 * A resident session is invalidated by the compiler's build universe, and the
 * documents behind an artifact are deliberately not in it, and that is the
 * property that keeps renaming a Markdown heading from costing a typecheck. The
 * cost is that no compiler input moves when the heading does, so unless
 * something else watches those paths, the graph answers with the heading the
 * document used to have for as long as the editor stays open.
 *
 * Both directions are defects, so both are asserted. Missing an edit leaves a
 * stale graph; reporting one that did not happen re-runs the publisher on every
 * request, which is plugin discovery plus a sidecar spawn per graph call for a
 * project that changed nothing.
 *
 * The added and deleted cases are why directories are walked rather than files
 * listed: a per-file state cannot notice a document that did not exist when the
 * list was taken. The shallow case is the other half of that: a pattern that
 * does not descend must not drag its subdirectories into a walk taken before
 * every request.
 *
 * 1. Build a project with a lint configuration and a document tree, take the
 *    published-input state and require it fresh against itself.
 * 2. Edit a document, add one, delete one and edit the configuration, requiring
 *    each to read stale while an unrelated file's edit does not.
 * 3. Require a non-recursive directory to ignore what lies below it.
 * 4. Delete the published file itself and require that to read stale too.
 *
 * @evidence contracts/testing.md#behavioral-verification ArtifactFreshness.isStale checks the actual published-input fingerprint and discovery authority; document/config changes withdraw reuse while unrelated source edits and nested edits below a shallow scope retain reuse.
 * @evidence contracts/testing.md#independent-expectations Independently authored filesystem edits and declared recursive/shallow inputs define expected freshness transitions. ArtifactInputs.fingerprint establishes each baseline; the test does not independently certify its hash encoding, but stale/fresh differences distinguish omitted or overbroad inputs.
 * @evidence contracts/testing.md#distinguishing-cases Fresh baseline, stale discovery/unavailable legacy authority, edited/added/deleted docs, changed config, missing/restored publication, unrelated source edits and shallow-versus-recursive directories retain separate failure identities.
 * @evidence contracts/testing.md#execution-ownership test_ttscgraph_artifacts_notice_a_document_or_config_edit directly invokes graph model owners in the shared source-unit process using isolated fixture files; it spawns no publisher, compiler or native host.
 */
export const test_ttscgraph_artifacts_notice_a_document_or_config_edit =
  (): void => {
    const root = TestProject.tmpdir("ttscgraph-artifact-inputs-");
    const config = path.join(root, "lint.config.ts");
    const docs = path.join(root, "docs");
    const sale = path.join(docs, "sale.md");
    const nested = path.join(docs, "nested", "refund.md");
    const unrelated = path.join(root, "src", "main.ts");

    write(config, "export default { rules: {} };\n");
    write(sale, "# Sale\n\n## Pricing\n");
    write(nested, "# Refund\n");
    write(unrelated, "export const value = 1;\n");

    const inputs: IArtifactInputs = {
      directories: [{ path: docs, recursive: true }],
      files: [config],
    };
    const artifacts = path.join(root, "artifacts.json");
    write(artifacts, "[]");
    let discoveryCurrent = true;
    const discovery = {
      status: "resolved" as const,
      plugins: [],
      isCurrent: () => discoveryCurrent,
    };
    const published: IPublishedArtifacts = {
      discovery,
      file: artifacts,
      fingerprint: ArtifactInputs.fingerprint(inputs),
      inputs,
    };

    assert.equal(
      ArtifactFreshness.isStale(published),
      false,
      "an answer read stale against the very state it was published from; every request would republish it",
    );

    discoveryCurrent = false;
    assert.equal(
      ArtifactFreshness.isStale(published),
      true,
      "changed discovery withdraws publication reuse",
    );
    discoveryCurrent = true;
    assert.equal(
      ArtifactFreshness.isStale({ ...published, discovery: undefined }),
      true,
      "legacy publication has no discovery authority",
    );
    assert.equal(
      ArtifactFreshness.isStale({
        ...published,
        discovery: { ...discovery, status: "unavailable" },
      }),
      true,
      "unavailable discovery cannot authorize reuse",
    );

    // An unrelated source edit is the compiler's business and not this one's.
    // Reporting it here would tie the publisher's cost to the edit loop it was
    // designed to stay out of.
    write(unrelated, "export const value = 2;\n");
    assert.equal(
      ArtifactFreshness.isStale(published),
      false,
      "a source edit outside the declared inputs was treated as a document change",
    );

    verifyStale(published, "an edited document", () =>
      write(sale, "# Sale\n\n## Discounts\n"),
    );
    verifyStale(published, "a document added below a declared tree", () =>
      write(path.join(docs, "nested", "coupon.md"), "# Coupon\n"),
    );
    verifyStale(published, "a deleted document", () => fs.rmSync(nested));
    verifyStale(published, "an edited lint configuration", () =>
      write(config, "export default { rules: { evidence: {} } };\n"),
    );

    // The published file is swept by a machine no session has a say in: a tmp
    // cleaner, a disk-cleanup pass, and the server is handed its path on every
    // request. Gone, and read as fresh, every later request fails as a broken
    // exchange and the only cure is restarting the editor; read as stale, the
    // next request writes it again and the session repairs itself.
    fs.rmSync(published.file!);
    assert.equal(
      ArtifactFreshness.isStale(published),
      true,
      "the published file was deleted and the answer still read fresh; the session would go on naming a path the server cannot read and fail every request until it was restarted",
    );
    write(published.file!, "[]");
    assert.equal(
      ArtifactFreshness.isStale(published),
      false,
      "the answer stayed stale after the file it names was written again, so the repair would republish on every request forever",
    );

    // A pattern such as `docs/*.md` names one directory's files. Walking below
    // it anyway is not merely extra work: on a pattern whose fixed prefix is the
    // project root, a bare `*.md`: it is every file in the repository, stated
    // before every graph request.
    const shallowInputs: IArtifactInputs = {
      directories: [{ path: docs, recursive: false }],
      files: [],
    };
    const shallow: IPublishedArtifacts = {
      discovery,
      file: null,
      fingerprint: ArtifactInputs.fingerprint(shallowInputs),
      inputs: shallowInputs,
    };
    write(path.join(docs, "nested", "voucher.md"), "# Voucher\n");
    assert.equal(
      ArtifactFreshness.isStale(shallow),
      false,
      "a non-recursive directory reported a change from a file below it, which means it walked a tree its pattern never named",
    );
    verifyStale(shallow, "a file added directly in a shallow directory", () =>
      write(path.join(docs, "tax.md"), "# Tax\n"),
    );
  };

/**
 * Apply one edit, require the answer to read stale, then republish so the next
 * case starts from a fresh state and proves its own edit rather than inheriting
 * the previous one's staleness.
 */
function verifyStale(
  published: IPublishedArtifacts,
  what: string,
  edit: () => void,
): void {
  edit();
  assert.equal(
    ArtifactFreshness.isStale(published),
    true,
    `${what} left the published artifacts reading fresh`,
  );
  published.fingerprint = ArtifactInputs.fingerprint(published.inputs);
}

function write(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, "utf8");
}
