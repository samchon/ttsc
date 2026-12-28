import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies per-reference products and manually declared external project
 * inputs.
 *
 * 1. Author the actual solution/reference configs and literal source membership.
 * 2. Deliver a referenced build-info write and retain its quiet product outcome.
 * 3. Create an external exact input and a referenced glob member and observe both.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual source config/reference traversal, output inference and project classification retain every original quiet and positive assertion through recorded subscriptions.
 * @evidence contracts/testing.md#independent-expectations Authored root/reference configs, separately literal source membership and exact build-info/input paths establish all expectations independently of topology output.
 * @evidence contracts/testing.md#distinguishing-cases A referenced exact JSON compiler product stays quiet while a same-directory glob member and missing external exact input produce project changes.
 * @evidence contracts/testing.md#execution-ownership This source unit owns manual project declarations and actual reference/output decisions with recorded observers. Native compiler population and OS delivery remain in the canonical configured CLI boundary.
 */
export const test_watch_topology_tracks_external_inputs_across_project_references =
  async (): Promise<void> => {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-project-input-solution-"),
    );
    const external = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-project-input-external-"),
    );
    const referenced = path.join(root, "packages", "contract");
    fs.mkdirSync(path.join(referenced, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(referenced, "src", "index.ts"),
      "export const contract = 1;\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(referenced, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          composite: true,
          tsBuildInfoFile: "api/state.json",
        },
        files: ["src/index.ts"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        files: [],
        references: [{ path: "./packages/contract" }],
      }),
      "utf8",
    );
    fs.mkdirSync(path.join(referenced, "api"), { recursive: true });

    const watch = new AuthoredTopology(root, (project) => {
      if (project.root === root) return [];
      assert.equal(project.root, referenced);
      return [path.join(referenced, "src", "index.ts")];
    });
    const api = path.join(referenced, "api");
    const spec = path.join(external, "docs", "spec.md");
    try {
      watch.topology.refresh(false);
      watch.declare([spec], [path.join(api, "**", "*.json")]);
      await watch.edit(path.join(api, "state.json"), "{}\n", true);
      assert.deepEqual(watch.changes, []);
      await watch.editInput(spec, "# External\n");
      await watch.editInput(path.join(api, "openapi.json"), "{}\n");
    } finally {
      watch.close();
    }
  };
