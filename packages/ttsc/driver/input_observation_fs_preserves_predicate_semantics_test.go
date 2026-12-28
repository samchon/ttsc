package driver

import (
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestInputObservationFSPreservesPredicateSemantics covers five named cases:
// native directory predicates, seven authored repeated-observation pairs,
// three authored conflicts, and two supplied graph-candidate proof views.
// It does not build a compiler Program or reproduce a real filesystem race.
//
// @evidence contracts/testing.md#behavioral-verification The native directory case preserves independent file/directory predicates. Seven authored observation pairs select their literal change failures, three authored cross-predicate conflicts select predicate-conflict, and supplied graph inputs report the observed candidate failure while retaining the rich speculative proof. Other state pairs and real races are not certified.
// @evidence contracts/testing.md#independent-expectations Each subtest builds its own literal predicate observations and expected proof outcomes.
// @evidence contracts/testing.md#distinguishing-cases The five named subtests cover compatible and conflicting predicate sets and graph-level reporting, so one decision difference fails one subtest.
// @evidence contracts/testing.md#execution-ownership This Go aggregate owns five sequential private cases. One uses an owned native directory and DefaultFS; the others directly merge supplied observations or attach proofs to an authored TransformGraph/Program DTO with no native compiler construction. Actual private operations are called without a consumer or product process, and the private cases are not separately selected declarations.
func TestInputObservationFSPreservesPredicateSemantics(t *testing.T) {
  t.Run("compatible-file-and-directory-predicates", testInputObservationFSKeepsFileAndDirectoryPredicatesIndependent)
  t.Run("every-repeated-predicate-change", testInputObservationFSRejectsEveryRepeatedPredicateChange)
  t.Run("impossible-predicate-sets", testInputObservationFSRejectsImpossiblePredicateSets)
  t.Run("observed-candidate-failure", testTransformGraphReportsObservedCandidateFailure)
  t.Run("rich-speculative-proof", testTransformGraphKeepsRichSpeculativeProof)
}

func testInputObservationFSKeepsFileAndDirectoryPredicatesIndependent(t *testing.T) {
  root := t.TempDir()
  directory := filepath.Join(root, "punycode.js")
  if err := os.Mkdir(directory, 0o755); err != nil {
    t.Fatal(err)
  }
  observed := newInputObservationFS(DefaultFS())
  if observed.FileExists(shimtspath.RootedFilePathFromAbsolute(directory)) {
    t.Fatal("directory unexpectedly satisfied FileExists")
  }
  if !observed.DirectoryExists(shimtspath.RootedDirectoryPathFromAbsolute(directory)) {
    t.Fatal("directory did not satisfy DirectoryExists")
  }

  proof, failure := observed.predicateProof(directory)
  if failure != "" {
    t.Fatalf("compatible predicates failed proof: %q", failure)
  }
  if proof.FileExists == nil || *proof.FileExists {
    t.Fatalf("FileExists proof = %#v, want false", proof.FileExists)
  }
  if proof.DirectoryExists == nil || !*proof.DirectoryExists {
    t.Fatalf("DirectoryExists proof = %#v, want true", proof.DirectoryExists)
  }
  if proof.Realpath == nil || !proof.Realpath.OK || !filepath.IsAbs(proof.Realpath.Path) {
    t.Fatalf("directory realpath proof = %#v, want absolute success", proof.Realpath)
  }
  hash, realpath, legacyFailure := observed.proof(directory)
  if legacyFailure != "" || hash == nil || *hash != observedDirectoryDigest || realpath == nil {
    t.Fatalf("legacy directory projection = %v, %v, failure %q", hash, realpath, legacyFailure)
  }
}

func testInputObservationFSRejectsEveryRepeatedPredicateChange(t *testing.T) {
  root := t.TempDir()
  cases := []struct {
    name     string
    first    TransformInputObservation
    second   TransformInputObservation
    expected inputProofFailure
  }{
    {
      name: "accessible-entries",
      first: TransformInputObservation{
        AccessibleEntries: &TransformInputEntriesObservation{Directories: []string{"alpha"}, Files: []string{}},
      },
      second: TransformInputObservation{
        AccessibleEntries: &TransformInputEntriesObservation{Directories: []string{"alpha", "beta"}, Files: []string{}},
      },
      expected: inputProofAccessibleEntriesChanged,
    },
    {
      name:     "directory-exists",
      first:    TransformInputObservation{DirectoryExists: boolPointer(false)},
      second:   TransformInputObservation{DirectoryExists: boolPointer(true)},
      expected: inputProofDirectoryExistsChanged,
    },
    {
      name:     "file-exists",
      first:    TransformInputObservation{FileExists: boolPointer(false)},
      second:   TransformInputObservation{FileExists: boolPointer(true)},
      expected: inputProofFileExistsChanged,
    },
    {
      name:     "read-availability",
      first:    TransformInputObservation{ReadFile: &TransformInputReadObservation{OK: false}},
      second:   TransformInputObservation{ReadFile: &TransformInputReadObservation{OK: true, Hash: "a"}},
      expected: inputProofContentChanged,
    },
    {
      name:     "read-content",
      first:    TransformInputObservation{ReadFile: &TransformInputReadObservation{OK: true, Hash: "a"}},
      second:   TransformInputObservation{ReadFile: &TransformInputReadObservation{OK: true, Hash: "b"}},
      expected: inputProofContentChanged,
    },
    {
      name:     "realpath",
      first:    TransformInputObservation{Realpath: &TransformInputRealpathObservation{OK: false}},
      second:   TransformInputObservation{Realpath: &TransformInputRealpathObservation{OK: true, Path: filepath.Join(root, "target")}},
      expected: inputProofRealpathChanged,
    },
    {
      name:     "stat",
      first:    TransformInputObservation{Stat: stringPointer("missing")},
      second:   TransformInputObservation{Stat: stringPointer("file")},
      expected: inputProofStatChanged,
    },
  }
  for _, entry := range cases {
    t.Run(entry.name, func(t *testing.T) {
      observed := newInputObservationFS(DefaultFS())
      key := observed.observationKey(filepath.Join(root, entry.name))
      observed.mergeObservation(key, observedInput{proof: entry.first})
      observed.mergeObservation(key, observedInput{proof: entry.second})
      if failure := observed.observations[key].failure; failure != entry.expected {
        t.Fatalf("failure = %q, want %q", failure, entry.expected)
      }
    })
  }
}

func testInputObservationFSRejectsImpossiblePredicateSets(t *testing.T) {
  root := t.TempDir()
  cases := []struct {
    name   string
    first  TransformInputObservation
    second TransformInputObservation
  }{
    {
      name:   "file-and-directory",
      first:  TransformInputObservation{FileExists: boolPointer(true)},
      second: TransformInputObservation{DirectoryExists: boolPointer(true)},
    },
    {
      name:   "missing-file-with-readable-content",
      first:  TransformInputObservation{FileExists: boolPointer(false)},
      second: TransformInputObservation{ReadFile: &TransformInputReadObservation{OK: true, Hash: "a"}},
    },
    {
      name: "entries-from-a-missing-directory",
      first: TransformInputObservation{AccessibleEntries: &TransformInputEntriesObservation{
        Directories: []string{"package"},
        Files:       []string{},
      }},
      second: TransformInputObservation{DirectoryExists: boolPointer(false)},
    },
  }
  for _, entry := range cases {
    t.Run(entry.name, func(t *testing.T) {
      observed := newInputObservationFS(DefaultFS())
      key := observed.observationKey(filepath.Join(root, entry.name))
      observed.mergeObservation(key, observedInput{proof: entry.first})
      observed.mergeObservation(key, observedInput{proof: entry.second})
      if failure := observed.observations[key].failure; failure != inputProofPredicateConflict {
        t.Fatalf("failure = %q, want %q", failure, inputProofPredicateConflict)
      }
    })
  }
}

func testTransformGraphReportsObservedCandidateFailure(t *testing.T) {
  root := t.TempDir()
  raced := filepath.ToSlash(filepath.Join("node_modules", "pkg.ts"))
  unobserved := filepath.ToSlash(filepath.Join("node_modules", "pkg.tsx"))
  observed := newInputObservationFS(DefaultFS())
  key := observed.observationKey(filepath.Join(root, filepath.FromSlash(raced)))
  observed.mergeObservation(key, observedInput{
    proof: TransformInputObservation{FileExists: boolPointer(false)},
  })
  observed.mergeObservation(key, observedInput{
    proof: TransformInputObservation{FileExists: boolPointer(true)},
  })
  graph := TransformGraph{
    Candidates: map[string][]string{"src/main.ts": {raced, unobserved}},
    Configs:    []string{},
    Edges:      map[string][]string{"src/main.ts": {}},
    Globals:    []string{},
  }
  graph.attachInputProof(&Program{inputObserver: observed}, root)
  if failure := graph.InputProofFailures[raced]; failure != string(inputProofFileExistsChanged) {
    t.Fatalf("observed candidate failure = %q, want %q", failure, inputProofFileExistsChanged)
  }
  if failure, found := graph.InputProofFailures[unobserved]; found {
    t.Fatalf("wholly unobserved candidate failure = %q", failure)
  }
}

func testTransformGraphKeepsRichSpeculativeProof(t *testing.T) {
  root := t.TempDir()
  candidate := filepath.ToSlash(filepath.Join("node_modules", "pkg.ts"))
  observed := newInputObservationFS(DefaultFS())
  key := observed.observationKey(filepath.Join(root, filepath.FromSlash(candidate)))
  observed.mergeObservation(key, observedInput{
    proof: TransformInputObservation{FileExists: boolPointer(true)},
  })
  graph := TransformGraph{
    Candidates: map[string][]string{"src/main.ts": {candidate}},
    Configs:    []string{},
    Edges:      map[string][]string{"src/main.ts": {}},
    Globals:    []string{},
  }
  graph.attachInputProof(&Program{inputObserver: observed}, root)
  proof, found := graph.InputObservations[candidate]
  if !found || proof.FileExists == nil || !*proof.FileExists {
    t.Fatalf("rich speculative proof = %#v, %v; want FileExists true", proof, found)
  }
  if failure, found := graph.InputProofFailures[candidate]; found {
    t.Fatalf("legacy projection failure superseded rich proof: %q", failure)
  }
}
