package driver

import (
  "slices"
  "testing"
)

// TestSessionResolvesEachAdmissionOnce verifies that checking failed lookups
// does not normalize each supplied spelling again (samchon/ttsc#3108).
//
//  1. Name a file by its own path and a path with a redundant component.
//  2. Measure the extra allocations of the second spelling for one lookup.
//  3. Require that allowance for Holds and a batch of 64 admissions.
//
// @evidence contracts/testing.md#behavioral-verification The session answers Contains, Holds and Accepts over the same parsed source. Go counts allocations for each request.
// @evidence contracts/testing.md#independent-expectations One lookup per path supplies the allowance. Subtracting the ordinary spelling excludes fixed batch and disk costs.
// @evidence contracts/testing.md#distinguishing-cases A longer spelling differs only in the work needed to normalize it. All answers must accept the same source.
// @evidence contracts/testing.md#execution-ownership One in-memory session owns the source and closes after measurement.
func TestSessionResolvesEachAdmissionOnce(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const content = "export const value = 1;\n"
  file := write("src/value.ts", content)
  alias := root + "/src/nested/../value.ts"
  session := newIncrementalSession(t, root)
  defer session.Close()
  extra := func(count int, ask func([]string) bool) float64 {
    measure := func(path string) float64 {
      paths := slices.Repeat([]string{path}, count)
      return testing.AllocsPerRun(10, func() {
        if !ask(paths) {
          t.Fatalf("refused %s", path)
        }
      })
    }
    return measure(alias) - measure(file)
  }
  one := extra(1, func(paths []string) bool { return session.Contains(paths[0]) })
  held := extra(1, func(paths []string) bool {
    member, same := session.Holds(paths[0], content)
    return member && same
  })
  batch := extra(64, func(paths []string) bool { return session.Accepts(paths...) })
  t.Logf("extra allocations: one lookup %.0f, held %.0f, batch %.0f", one, held, batch)
  if held > one || batch > 64*one {
    t.Errorf("repeated normalization: held %.0f, batch %.0f, one lookup %.0f", held, batch, one)
  }
}
