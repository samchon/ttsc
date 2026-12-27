import assert from "node:assert/strict";
import path from "node:path";

import { CapabilityProject } from "../../internal/CapabilityProject";

/**
 * Verifies that a plugin load cannot certify an unproved flag selection.
 * A valid plugin build can succeed under the fallback after a probe failed.
 *
 * 1. Fail the first stored flag query and inspect the loader's publication.
 * 2. Load again with unchanged inputs and check the recovered build flags.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loader evaluates a descriptor and builds a check plugin twice with one project cache.
 * @evidence contracts/testing.md#independent-expectations The settings file supplies a known custom tag and the command responder records the build flags. Only the failed selection must withdraw complete observations.
 * @evidence contracts/testing.md#distinguishing-cases The loader has the same project, source and compiler hook during both loads. Every other command has its usual reply.
 * @evidence contracts/testing.md#execution-ownership CapabilityProject provides private files, in-process descriptor and Go command responders and its own environment.
 */
export function test_plugin_build_environment_loader_retries_project_flags(): void {
  const project = new CapabilityProject({
    "compiler/go.mod": "module github.com/microsoft/TypeScript/tsc\n",
    "compiler/internal/batch/batch.go": "package batch\n",
    flags: "GOFLAGS=-tags=custom\n",
  });
  const { root, go, env } = project;
  env.TTSC_TSGO_SOURCE = path.join(root, "compiler");
  env.GOENV = path.join(root, "flags");
  const answer = go.reply;
  let probes = 0;
  const flags: (string | undefined)[] = [];
  go.reply = (query) => {
    if (
      query.args[0] === "env" &&
      query.args[2] === "GOFLAGS" &&
      ++probes === 1
    )
      return { status: 1 };
    if (query.args[0] === "build") flags.push(query.env.GOFLAGS);
    return answer(query);
  };
  const load = () => project.load(() => {});
  const fallback = load();
  assert.equal(
    fallback.observationsComplete,
    false,
    "loader certified an unproved flag fallback",
  );
  const recovered = load();
  assert.equal(recovered.observationsComplete, undefined);
  assert.deepEqual(flags, [
    "-tags=ttsc_compiler_batch",
    "-tags=custom,ttsc_compiler_batch",
  ]);
}
