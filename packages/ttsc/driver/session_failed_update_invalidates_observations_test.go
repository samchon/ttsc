package driver

import (
  "context"
  "testing"
)

// TestSessionFailedUpdateInvalidatesObservationsAndPreservesOverrides verifies
// that when Session.update fails to construct a replacement Program after
// s.renew() has already cleared source observations, the session drops its
// invalidated observer instead of leaving split-brain observations, and
// applyInstalled does not drop overrides or report a completed load when no
// replacement was installed.
//
//  1. Load an in-memory session with recorded compiler observations and an
//     installed override for a non-member path.
//  2. Cancel the session's update context so shimcompiler.NewProgram returns
//     (nil, context.Canceled) after s.renew() runs.
//  3. Apply an edit that forces a full Program construction and require
//     CompilerObservations to report false, loads to equal 0, and the
//     pre-existing override to remain intact.
//
// @evidence contracts/testing.md#behavioral-verification Runs real Session.ApplyAll and Session.update on an in-memory session with a canceled update context and inspects CompilerObservations, apply counts, and overlay override retention.
// @evidence contracts/testing.md#independent-expectations Expected absence of valid observations, zero completed loads, and preserved override text follow directly from the generation-atomicity contract.
// @evidence contracts/testing.md#distinguishing-cases Verifies observations were present before the failed update so post-failure invalidation is proven to result from the failed update itself.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test over memoryFS with no subprocesses.
func TestSessionFailedUpdateInvalidatesObservationsAndPreservesOverrides(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  indexPath := write("src/index.ts", "export const value = 1;\n")
  extraPath := root + "/src/departed.ts"

  session := newIncrementalSession(t, root)
  defer session.Close()

  if _, ok := session.Program().CompilerObservations(); !ok {
    t.Fatal("expected compiler observations before failed update")
  }

  session.install([]SessionEdit{{Path: extraPath, Content: "export const kept = true;\n"}})
  extraKey := session.overlay.key(extraPath)
  if _, ok := session.overlay.overrides[extraKey]; !ok {
    t.Fatal("expected pre-installed override before failed update")
  }

  canceledCtx, cancel := context.WithCancel(t.Context())
  cancel()
  session.updateCtx = canceledCtx

  updates, loads := session.ApplyAll([]SessionEdit{{
    Path:    indexPath,
    Content: "import './missing';\nexport const value = 2;\n",
  }})
  if updates != 0 || loads != 0 {
    t.Fatalf("failed update reported completed counts: updates=%d loads=%d (want 0, 0)", updates, loads)
  }
  if obs, ok := session.Program().CompilerObservations(); ok {
    t.Fatalf("failed update left wiped observations claiming validity: %d entries", len(obs))
  }
  if _, ok := session.overlay.overrides[extraKey]; !ok {
    t.Fatal("failed update dropped pre-existing override even though no replacement Program was installed")
  }
}
