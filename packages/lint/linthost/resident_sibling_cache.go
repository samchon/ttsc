package linthost

import (
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// siblingLintState holds the resident rule/engine memo, per-file lint cache,
// and whole-sibling result cache for one reached sibling workspace package.
type siblingLintState struct {
  rules            residentRuleCache
  engine           *Engine
  engineGeneration uint64
  engineSerial     bool
  engineCwd        string
  engineBuilds     int
  fileCache        residentFileLintCache
  projectResults   projectResults

  cachedEngine   *Engine
  cachedFiles    []*shimast.SourceFile
  cachedFindings []*Finding
  cachedUnknown  []string
  cachedValid    bool
  // cachedTargets is the import target index's version the result stands for.
  cachedTargets uint64
  // cachedLinks are the links the result stands under.
  cachedLinks *pathLinks
  wholeHits   atomic.Int64
}

func (s *siblingLintState) clear() {
  if s == nil {
    return
  }
  s.resetEngine()
}

func (s *siblingLintState) resetEngine() {
  if s == nil {
    return
  }
  s.engine = nil
  s.engineGeneration = 0
  s.fileCache.clear()
  s.projectResults.clear()
  s.clearWholeCache()
}

func (s *siblingLintState) clearWholeCache() {
  s.cachedEngine = nil
  s.cachedFiles = nil
  s.cachedFindings = nil
  s.cachedUnknown = nil
  s.cachedLinks = nil
  s.cachedValid = false
}

func (s *siblingLintState) invalidateTypeFindings() {
  if s == nil {
    return
  }
  s.fileCache.invalidateTypeFindings()
  s.clearWholeCache()
}

// invalidateAffectedTypeFindings drops the sibling's type-scoped results for the
// files of affected, and its whole result when that covers one of them.
func (s *siblingLintState) invalidateAffectedTypeFindings(affected affectedFileSet) {
  if s == nil {
    return
  }
  s.fileCache.invalidateAffectedTypeFindings(affected)
  if s.cachedValid && s.cachedEngine != nil && s.cachedEngine.hasTypeScopedRules && affected.intersects(s.cachedFiles) {
    s.clearWholeCache()
  }
}

func (s *siblingLintState) prune(live map[*shimast.SourceFile]struct{}) {
  if s == nil {
    return
  }
  s.fileCache.prune(live)
  if !s.cachedValid || len(s.cachedFiles) == 0 {
    return
  }
  for _, file := range s.cachedFiles {
    if _, ok := live[file]; !ok {
      s.clearWholeCache()
      return
    }
  }
}
