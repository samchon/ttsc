import { TestProject } from "@ttsc/testing";
import fs from "node:fs";
import path from "node:path";

import { serviceCorpus } from "../batch/serviceCorpus";

/**
 * Verifies public compiler and service requests over a focused native project.
 *
 * 1. Prepare the two authored source owners and link their real producer.
 * 2. Run the original compiler/service observations and join native close.
 *
 * @evidence contracts/testing.md#behavioral-verification The reused service body observes actual one-shot compiler output, resident repeat and alias responses, a successful overlay, invalid update refusal and post-close rejection. It joins the actual resident child.
 * @evidence contracts/testing.md#independent-expectations The original fixture declares before and after markers, a known invalid assigned type, a real executable path and stable disk bytes independently of the service implementation.
 * @evidence contracts/testing.md#distinguishing-cases One-shot versus resident delivery, present versus missing alias-backed input and successful versus rejected update each has a separate oracle in the service body.
 * @evidence contracts/testing.md#execution-ownership The Linux arm64 compatibility entry awaits the compiler.resident-service receipt. The fixture supplies its working directory and the service owns actual processes and replies.
 * @evidence contracts/e2e.md#necessary-boundary Real compiler, workspace banner producer, project-relative Node selection and resident process framing must agree. Portable reply and admission decisions remain in direct tests.
 * @evidence contracts/e2e.md#shared-execution The one-shot compiler and resident use the same authored project and shared Go objects. Separate entry points require separate native lifetimes. Every compatible resident request shares the latter lifetime.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The fixture owns a separate project and cache. The carried body removes aliases only after actual close. Native close failure retains the tracked allocation.
 * @evidence contracts/e2e.md#preserved-coverage The original resident service product values, refusal, source isolation and closure checks run without the full esbuild fixture.
 */
export async function case_compiler_resident_service(): Promise<void> {
  const allocation = TestProject.tmpdir("ttsc-compiler-service-");
  const owner = TestProject.physicalPath(allocation);
  const root = path.join(owner, "project");
  const cache = path.join(owner, "cache");
  const fixture = path.join(import.meta.dirname, "../../fixtures/shared/tools");
  const service = path.join(root, "tools/service");
  for (const name of ["service", "service-outside"])
    fs.cpSync(path.join(fixture, name), path.join(root, "tools", name), {
      recursive: true,
    });
  fs.mkdirSync(cache);
  const modules = path.join(root, "node_modules/@ttsc");
  fs.mkdirSync(modules, { recursive: true });
  fs.symlinkSync(
    path.join(TestProject.WORKSPACE_ROOT, "packages/banner"),
    path.join(modules, "banner"),
    "junction",
  );
  fs.symlinkSync(
    path.dirname(fs.realpathSync.native(process.execPath)),
    path.join(service, "runtime-node"),
    "junction",
  );
  await serviceCorpus({ root, cache }, (reason) =>
    TestProject.retainTemporaryDirectory(allocation, reason),
  );
}
