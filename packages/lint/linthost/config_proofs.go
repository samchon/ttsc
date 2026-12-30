package linthost

import (
  "errors"
  "os"
  "path/filepath"
  "sync"
)

// configProofs compares the recorded inputs of lint configs with the disk
// during one check. The packages of a workspace usually share one config, so
// each question is asked once and answers all of them. An answer never outlives
// the check: an edit that lands inside it is found by the next one, because what
// is compared are the bytes the config was evaluated from.
//
// A nil *configProofs asks every time. An evaluation is compared so before it is
// kept, because an answer from before it says nothing about what it read.
type configProofs struct {
  mu      sync.Mutex
  answers map[configQuestion]func() string
  // candidates holds what discovery found under each config name it tried.
  candidates map[string]func() (os.FileInfo, error)
  // loading holds the configs being looked up or evaluated, by their cache key.
  loading map[string]*configLoad
  // kept is the memory the configs of the check are evaluated through. Nil is
  // the memory of the process.
  kept *configEvaluations
}

// evaluations returns the memory that configs are evaluated through.
func (p *configProofs) evaluations() *configEvaluations {
  if p == nil || p.kept == nil {
    return processConfigEvaluations
  }
  return p.kept
}

type configQuestion struct{ about, location string }

const (
  configRealpathQuestion = "realpath"
  configEntryQuestion    = "probed name"
  // A published listing is read before the names in it are compared, so that
  // comparison takes no answer from before the listing.
  configListingQuestion     = "listing"
  configListedEntryQuestion = "listed name"
)

// ask returns the answer to a question about one path. Packages that ask at the
// same time wait for the first of them.
func (p *configProofs) ask(about, location string, answer func(string) string) string {
  if p == nil {
    return answer(location)
  }
  question := configQuestion{about, location}
  p.mu.Lock()
  once, asked := p.answers[question]
  if !asked {
    once = sync.OnceValue(func() string { return answer(location) })
    if p.answers == nil {
      p.answers = map[configQuestion]func() string{}
    }
    p.answers[question] = once
  }
  p.mu.Unlock()
  return once()
}

// forget drops the answers about recorded inputs.
func (p *configProofs) forget() {
  if p == nil {
    return
  }
  p.mu.Lock()
  defer p.mu.Unlock()
  clear(p.answers)
}

// configLoad is one lookup or evaluation of a config that packages of the check
// wait for. Its result is written before done closes.
type configLoad struct {
  done      chan struct{}
  evaluated evaluatedConfigFile
  err       error
}

// loadOnce runs load for the first package that needs the config of this key.
// Packages that ask before it ends wait and take its result, a failure too, so a
// config that a whole workspace shares starts one process. Nothing is held after
// the load: what may be reused then is the decision of the evaluation cache.
func (p *configProofs) loadOnce(key string, load func() (evaluatedConfigFile, error)) (evaluatedConfigFile, error) {
  if p == nil {
    return load()
  }
  p.mu.Lock()
  if running, ok := p.loading[key]; ok {
    p.mu.Unlock()
    <-running.done
    return running.evaluated, running.err
  }
  own := &configLoad{done: make(chan struct{}), err: errors.New("@ttsc/lint: loading a config did not finish")}
  if p.loading == nil {
    p.loading = map[string]*configLoad{}
  }
  p.loading[key] = own
  p.mu.Unlock()
  // A load that panics leaves the error above to the packages that wait.
  defer func() {
    p.mu.Lock()
    delete(p.loading, key)
    p.mu.Unlock()
    close(own.done)
  }()
  own.evaluated, own.err = load()
  return own.evaluated, own.err
}

// statOnce returns a stat that asks for each path once in the check. Discovery
// walks upward from every package, so all of them try the names in the
// directories they share.
func (p *configProofs) statOnce(stat func(string) (os.FileInfo, error)) func(string) (os.FileInfo, error) {
  if p == nil {
    return stat
  }
  return func(location string) (os.FileInfo, error) {
    p.mu.Lock()
    once, asked := p.candidates[location]
    if !asked {
      once = sync.OnceValues(func() (os.FileInfo, error) { return stat(location) })
      if p.candidates == nil {
        p.candidates = map[string]func() (os.FileInfo, error){}
      }
      p.candidates[location] = once
    }
    p.mu.Unlock()
    return once()
  }
}

// current reports whether every recorded input is as the evaluation read it.
func (p *configProofs) current(dependencies []configDependencyFingerprint) bool {
  return p.currentForEntry(dependencies, "", "")
}

// currentForEntry reports whether every recorded input matches the disk while
// reusing the already-read regular entry file's SHA-256 digest instead of
// re-reading and re-hashing entryPath from disk.
func (p *configProofs) currentForEntry(
  dependencies []configDependencyFingerprint,
  entryPath string,
  entryDigest string,
) bool {
  cleanEntry := ""
  if entryPath != "" && entryDigest != "" {
    cleanEntry = filepath.Clean(entryPath)
  }
  for _, dependency := range dependencies {
    if !dependency.IdentityStable || !sameConfigDependencyRealpath(dependency.Realpath, p.realpath(dependency.Path)) {
      return false
    }
    // An empty digest means the evaluation could not hold the input still.
    if dependency.Digest == "" {
      return false
    }
    if dependency.Entries != nil {
      if !p.entriesAreCurrent(configEntryQuestion, dependency) {
        return false
      }
      continue
    }
    if cleanEntry != "" &&
      dependency.Kind == configDependencyFile &&
      filepath.Clean(dependency.Path) == cleanEntry {
      if entryDigest != dependency.Digest {
        return false
      }
      continue
    }
    if p.digest(dependency.Kind, dependency) != dependency.Digest {
      return false
    }
  }
  return true
}

// directories returns the dependencies with the listing digest each narrowed
// directory has now. The listing is read before its entries are compared, so an
// unchanged comparison proves the evaluation also holds under that listing. A
// directory that fails it keeps its recorded digest and loses its identity
// proof.
func (p *configProofs) directories(dependencies []configDependencyFingerprint) []configDependencyFingerprint {
  current := append([]configDependencyFingerprint(nil), dependencies...)
  for index := range current {
    dependency := &current[index]
    if dependency.Entries == nil || !dependency.IdentityStable {
      continue
    }
    listing := p.digest(configListingQuestion, *dependency)
    if listing == "" || listing != dependency.Digest && !p.entriesAreCurrent(configListedEntryQuestion, *dependency) {
      dependency.IdentityStable = false
      continue
    }
    dependency.Digest = listing
  }
  return current
}

// entriesAreCurrent compares only the names that can change a resolution in
// this directory, at one or two metadata reads each.
func (p *configProofs) entriesAreCurrent(about string, dependency configDependencyFingerprint) bool {
  for name, recorded := range dependency.Entries {
    if p.ask(about, filepath.Join(dependency.Path, name), configEntryDigest) != recorded {
      return false
    }
  }
  return true
}

// realpath returns the physical path of an input, or nil when it has none. The
// inputs of a check share most of their directories, so below one that is its own
// physical path only the last name is asked about.
func (p *configProofs) realpath(location string) *string {
  physical := p.ask(configRealpathQuestion, location, func(location string) string {
    if parent := filepath.Dir(location); p != nil && filepath.IsAbs(location) && filepath.Clean(location) == location && parent != location {
      if above := p.realpath(parent); above != nil && *above == parent && !leadsElsewhere(location) {
        if _, err := os.Stat(location); err != nil {
          return ""
        }
        return location
      }
    }
    if resolved := configDependencyRealpath(location); resolved != nil {
      return *resolved
    }
    return ""
  })
  if physical == "" {
    return nil
  }
  return &physical
}

// digest returns the digest an input of this kind has now, or nothing when it
// cannot be read.
func (p *configProofs) digest(about string, dependency configDependencyFingerprint) string {
  return p.ask(about, dependency.Path, func(string) string {
    digest, err := configDependencyDigest(dependency)
    if err != nil {
      return ""
    }
    return digest
  })
}

// configDependencyDigestsAreCurrent asks the disk itself, whatever the check
// found before.
func configDependencyDigestsAreCurrent(dependencies []configDependencyFingerprint) bool {
  return (*configProofs)(nil).current(dependencies)
}
