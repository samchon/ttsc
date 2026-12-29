package evidence

import (
  "io/fs"
  "sort"
)

// markdownCapture owns the first Markdown observations of one Check. Its
// inventories retain the first consumed bytes' interpretation and address;
// walking another population never rereads an already captured address.
// Different file selections may require another walk, while equal selections
// replay the original walk, including failed observations and pruning.
//
// The host keeps the witness of each actual operation. This capture neither
// certifies freshness nor restores withdrawn authority. An edit after an
// observation belongs to a later Check; downstream reusable delivery still
// validates the original witnesses. Hints projects the same captured snapshot.
//
// Base and artifact-address keys keep citation spaces distinct, while ordered
// file-glob semantics determine traversal sharing. Loaders apply symbol and
// severity policy anew. Native paths and directory entries come from the
// ordinary input reader without an inferred case or symlink policy.
//
// A capture parses each addressed file once. Replaying recorded entries costs
// a traversal of those entries without raw reads or parsing; new file selections
// may require another discovery, for which the reader of the Check lists no
// directory twice. Key construction depends on glob text and
// population sizes, including sorting distinct ordered glob sets.
//
// Check releases its maps and traversal records when evaluation ends. Their
// storage grows with addressed files, parsed bytes, selected traversal entries
// and distinct file selections. A clean Corpus retains the inventories needed
// for Hints. The capture owns no descriptor or task.
type markdownCapture struct {
  inputs       evidenceInputReader
  cache        *markdownInventoryCache
  bases        map[string]markdownCapturedBase
  walks        map[string]markdownCapturedWalk
  inventories  map[string]map[string]markdownCapturedInventory
  walkFailures map[string]error
  walkErrors   map[string]map[string]error
}

type markdownCapturedBase struct {
  from    string
  problem string
}

type markdownCapturedWalk struct {
  entries []markdownWalkObservation
  err     error
}

type markdownWalkObservation struct {
  path  string
  entry fs.DirEntry
  err   error
}

type markdownCapturedInventory struct {
  inventory *artifactInventory
  err       error
}

// resolve retains the first base resolution, including an unusable root.
// Base.Absolute is the existing declared address-space identity, so physical
// aliases are not collapsed by this capture.
func (capture *markdownCapture) resolve(base populationBase) (string, string) {
  if prior, ok := capture.bases[base.Absolute]; ok {
    return prior.from, prior.problem
  }
  observation := markdownCapturedBase{problem: baseDirectoryProblem(base, artifactMarkdown, capture.inputs)}
  if observation.problem == "" {
    var resolved bool
    observation.from, resolved = resolvedBaseDirectory(base, capture.inputs)
    if !resolved {
      observation.problem = unresolvedBaseProblem(base, artifactMarkdown)
    }
  }
  if capture.bases == nil {
    capture.bases = map[string]markdownCapturedBase{}
  }
  capture.bases[base.Absolute] = observation
  return observation.from, observation.problem
}

// walk replays only a traversal with the same file-selection semantics. The
// loader's traversal decisions depend on those globs, not its symbol/severity
// projection. A new selection delegates discovery to the ordinary reader.
func (capture *markdownCapture) walk(base populationBase, from string, globs populationGlobs, visit fs.WalkDirFunc) error {
  key := globs.key(base)
  if prior, ok := capture.walks[key]; ok {
    for _, observation := range prior.entries {
      if err := visit(observation.path, observation.entry, observation.err); err != nil && err != fs.SkipDir {
        return err
      }
    }
    return prior.err
  }
  if err := capture.walkFailures[base.Absolute]; err != nil {
    return err
  }
  observation := markdownCapturedWalk{}
  observedErrors := map[string]bool{}
  observation.err = capture.inputs.WalkDir(from, func(path string, entry fs.DirEntry, err error) error {
    if prior := capture.walkErrors[base.Absolute][path]; prior != nil {
      err = prior
    } else if err != nil {
      if capture.walkErrors == nil {
        capture.walkErrors = map[string]map[string]error{}
      }
      if capture.walkErrors[base.Absolute] == nil {
        capture.walkErrors[base.Absolute] = map[string]error{}
      }
      capture.walkErrors[base.Absolute][path] = err
    }
    if err != nil {
      observedErrors[path] = true
    }
    observation.entries = append(observation.entries, markdownWalkObservation{path: path, entry: entry, err: err})
    return visit(path, entry, err)
  })
  // Broader discovery can omit an earlier failed entry after a deletion or
  // pruning change. Its first failure still belongs to this snapshot; replay
  // it through the new phase's relevance, severity and population-health gate.
  // None of them ends the walk: a failure of the base itself returned above.
  if observation.err == nil {
    failedPaths := make([]string, 0, len(capture.walkErrors[base.Absolute]))
    for path := range capture.walkErrors[base.Absolute] {
      if !observedErrors[path] {
        failedPaths = append(failedPaths, path)
      }
    }
    sort.Strings(failedPaths)
    for _, path := range failedPaths {
      err := capture.walkErrors[base.Absolute][path]
      observation.entries = append(observation.entries, markdownWalkObservation{path: path, err: err})
      _ = visit(path, nil, err)
    }
  }
  if observation.err != nil {
    if capture.walkFailures == nil {
      capture.walkFailures = map[string]error{}
    }
    capture.walkFailures[base.Absolute] = observation.err
  }
  if capture.walks == nil {
    capture.walks = map[string]markdownCapturedWalk{}
  }
  capture.walks[key] = observation
  return observation.err
}

// read retains successful parses and failed reads alike. The first actual
// reader invocation supplies the only consumed-byte witness for this address;
// the capture never retries a failure in another phase of the same Check.
func (capture *markdownCapture) read(address artifactAddress, current string) (*artifactInventory, error) {
  if prior, ok := capture.inventories[address.Base.Absolute][address.Relative]; ok {
    return prior.inventory, prior.err
  }
  content, err := capture.inputs.ReadFile(current)
  var inventory *artifactInventory
  if err == nil {
    inventory = capture.cache.scan(address, content)
  } else {
    inventory = &artifactInventory{Path: address.Display, Type: artifactMarkdown, LoadFailed: true}
  }
  if capture.inventories == nil {
    capture.inventories = map[string]map[string]markdownCapturedInventory{}
  }
  if capture.inventories[address.Base.Absolute] == nil {
    capture.inventories[address.Base.Absolute] = map[string]markdownCapturedInventory{}
  }
  capture.inventories[address.Base.Absolute][address.Relative] = markdownCapturedInventory{inventory: inventory, err: err}
  return inventory, err
}
