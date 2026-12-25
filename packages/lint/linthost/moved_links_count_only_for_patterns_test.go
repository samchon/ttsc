package linthost

import (
  "path/filepath"
  "testing"
)

// TestMovedLinksCountOnlyForPatterns verifies that a moved physical path puts an
// answer in doubt only for a config that matches patterns against physical paths.
//
// Every moved source once lost its findings, also under a config that gives all
// files the same rules, so each rule ran again to the same answer.
//
//  1. Move the directory of one source, and neither its name nor the directory
//     that the patterns are relative to.
//  2. Ask configs without a pattern, with one, and of an unknown kind.
//  3. Require doubt about that source alone, and only where a pattern can be.
//
// @evidence contracts/testing.md#behavioral-verification The comparison that every cache of config answers asks decides each row.
// @evidence contracts/testing.md#independent-expectations Each row states whether its config can say something else about a source that lies elsewhere.
// @evidence contracts/testing.md#distinguishing-cases A files and an ignores pattern separate from none and from one without a directory, which matches the name. Wrapped resolvers separate from bare ones, and a resolver of another kind from those whose patterns are known.
// @evidence contracts/testing.md#execution-ownership Pure values in process, without a filesystem.
func TestMovedLinksCountOnlyForPatterns(t *testing.T) {
  runBesideOthers(t)
  const linked, plain = "/app/linked/one.ts", "/app/src/one.ts"
  now := &pathLinks{Directories: map[string]string{filepath.FromSlash("/app/linked"): filepath.FromSlash("/moved")}}
  store := func(entry ConfigEntry) *ConfigStore {
    entry.Rules = RuleConfig{"no-var": SeverityError}
    return &ConfigStore{entries: []ConfigEntry{entry}}
  }
  everywhere := store(ConfigEntry{BaseDir: "/app"})
  scoped := store(ConfigEntry{BaseDir: "/app", Files: []string{"src/**"}})

  for _, row := range []struct {
    name     string
    resolver RuleResolver
    doubted  bool
  }{
    {name: "no pattern", resolver: everywhere},
    {name: "no pattern, wrapped", resolver: boundProjectRuleResolver{RuleResolver: formatCommandResolver{inner: everywhere}}},
    {name: "no config", resolver: (*ConfigStore)(nil)},
    {name: "plain rules", resolver: RuleConfig{"no-var": SeverityError}},
    {name: "inline rules", resolver: InlineRuleResolver{Rules: RuleConfig{"no-var": SeverityError}}},
    {name: "a pattern without a directory", resolver: store(ConfigEntry{Files: []string{"src/**"}})},
    {name: "a files pattern", resolver: scoped, doubted: true},
    {name: "a files pattern, wrapped", resolver: boundProjectRuleResolver{RuleResolver: formatCommandResolver{inner: scoped}}, doubted: true},
    {name: "an ignores pattern", resolver: store(ConfigEntry{BaseDir: "/app", Ignores: []string{"moved/**"}}), doubted: true},
    {name: "another kind of resolver", resolver: leaseObservingConfig{}, doubted: true},
  } {
    t.Run(row.name, func(t *testing.T) {
      moved := now.movedSince(nil, row.resolver)
      if !row.doubted {
        if moved != nil {
          t.Fatal("a moved path put an answer in doubt that does not depend on it")
        }
        return
      }
      if moved == nil || !moved(linked) || moved(plain) {
        t.Fatal("the source that moved must be the only one in doubt")
      }
    })
  }
}
