package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "path/filepath"
  "sync"
  "sync/atomic"
  "testing"
  "testing/synctest"
)

// TestConfigProofsEvaluateASharedConfigOnce verifies that packages of one check
// that need the same config together start one evaluation of it.
//
// Four sibling packages load at the same time and usually share one typed
// config. Each found the cache empty and started a compiler process of its own
// for the same answer (samchon/ttsc#3603).
//
//  1. Let four packages of one check ask for a config that nothing holds. Stop
//     every evaluation until no package can go on, and count them.
//  2. Require one evaluation, whose value or whose failure reaches all four.
//  3. Ask once more after each round. A value is kept, and a failure is not.
//  4. Ask for two different configs together. Each needs its own evaluation.
//
// @evidence contracts/testing.md#behavioral-verification The loader of every executable config runs with a counting evaluator, and each package's own answer is compared.
// @evidence contracts/testing.md#independent-expectations One text has one evaluation, so the counts follow from the number of texts. The values and the failure are authored.
// @evidence contracts/testing.md#distinguishing-cases A success and a failure are shared alike and kept differently. Two configs reject a loader that lets every package wait for one evaluation.
// @evidence contracts/testing.md#execution-ownership Goroutines of one synctest bubble meet at a channel, without a delay or a process. The config and the disk cache are temporary files.
func TestConfigProofsEvaluateASharedConfigOnce(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  failure := errors.New("the config throws")
  for _, row := range []struct {
    name    string
    configs int
    failure error
    // later counts the evaluations that another request starts afterwards.
    later int64
  }{
    {name: "a value", configs: 1},
    {name: "a failure", configs: 1, failure: failure, later: 1},
    {name: "two configs", configs: 2},
  } {
    t.Run(row.name, func(t *testing.T) {
      directory := realProjectPath(t.TempDir())
      kept := configEvaluationsIn(t.TempDir())
      configs := make([]string, row.configs)
      for i := range configs {
        configs[i] = filepath.Join(directory, string(rune('a'+i))+".config.ts")
        if err := os.WriteFile(configs[i], []byte("export default {};\n"), 0o644); err != nil {
          t.Fatal(err)
        }
      }
      synctest.Test(t, func(t *testing.T) {
        var evaluations atomic.Int64
        release := make(chan struct{})
        evaluate := func(location string) (evaluatedConfigFile, error) {
          evaluations.Add(1)
          <-release
          if row.failure != nil {
            return evaluatedConfigFile{}, row.failure
          }
          body, err := os.ReadFile(location)
          if err != nil {
            return evaluatedConfigFile{}, err
          }
          digest := sha256.Sum256(body)
          return evaluatedConfigFile{
            value: location,
            dependencyDigests: []configDependencyFingerprint{{
              Path:           location,
              Digest:         hex.EncodeToString(digest[:]),
              IdentityStable: true,
              Kind:           configDependencyFile,
              Realpath:       configDependencyRealpath(location),
              Scope:          configDependencyWatch,
            }},
            dependenciesTracked: true,
          }, nil
        }
        check := &configProofs{kept: kept}
        ask := func(location string) {
          evaluated, err := loadCachedConfigEvaluation(check, location, evaluate)
          if !errors.Is(err, row.failure) || err == nil && evaluated.value != location {
            t.Errorf("%s answered %v, %v", filepath.Base(location), evaluated.value, err)
          }
        }
        var packages sync.WaitGroup
        for i := range 4 {
          packages.Go(func() { ask(configs[i%len(configs)]) })
        }
        synctest.Wait()
        if got := evaluations.Load(); got != int64(row.configs) {
          t.Errorf("four packages started %d evaluations of %d configs", got, row.configs)
        }
        close(release)
        packages.Wait()
        before := evaluations.Load()
        ask(configs[0])
        if got := evaluations.Load() - before; got != row.later {
          t.Errorf("a later request started %d evaluations, want %d", got, row.later)
        }
      })
    })
  }
}
