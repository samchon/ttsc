package banner_test

import (
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestConfigRejectsUnknownTsconfigKeys verifies that unknown tsconfig plugin entry keys are rejected.
//
// Banner configuration must live exclusively in a banner.config.* file. Any key
// in the tsconfig plugin entry that is not the single accepted "configFile" key
// (or a framework-owned key like "transform"/"enabled") must produce a specific
// error that names the offending key and points users at the config file. This
// prevents silent no-ops when a user adds "text" inline expecting a banner.
//
//  1. Pass each formerly-accepted inline key ("text", "config") in the config map.
//  2. Assert a non-nil error whose message names the key and mentions "configFile".
//  3. Confirm that an empty entry, "configFile" itself and framework keys
//     ("transform", "enabled", "name", "stage") are accepted.
//
// @evidence contracts/testing.md#behavioral-verification Calls bannerValidateBannerConfig to reject unsupported keys with key/error/remedy text, accept an empty entry, configFile and framework keys, and reject inline text/config through resolveBannerText.
// @evidence contracts/testing.md#independent-expectations The banner entry accepts configFile plus transform, enabled, name and stage. Options belong in a separate file, so the seven literal other keys must fail.
// @evidence contracts/testing.md#distinguishing-cases Owns text/config/banner/options/after/before/phase rejection, permitted framework/configFile keys and validation propagated through resolveBannerText; no config is evaluated after those early errors.
// @evidence contracts/testing.md#execution-ownership Runs bannerValidateBannerConfig and early validation in bannerResolveBannerText in the Go test process; neither call reads a file.
func TestConfigRejectsUnknownTsconfigKeys(t *testing.T) {
  for _, key := range []string{"text", "config", "banner", "options", "after", "before", "phase"} {
    err := bannerValidateBannerConfig(map[string]any{key: "some value"})
    if err == nil {
      t.Fatalf("expected error for key %q, got nil", key)
    }
    for _, part := range []string{key, "unsupported key", "configFile"} {
      if !strings.Contains(err.Error(), part) {
        t.Fatalf("error for key %q should contain %q: %v", key, part, err)
      }
    }
  }

  // Framework keys and the one banner-specific key pass, alone and absent.
  for _, config := range []map[string]any{
    {},
    {"configFile": "banner.config.json"},
    {"transform": "@ttsc/banner"},
    {"enabled": true},
    {"name": "@ttsc/banner"},
    {"stage": "transform"},
  } {
    if err := bannerValidateBannerConfig(config); err != nil {
      t.Fatalf("entry %#v should be accepted: %v", config, err)
    }
  }

  // resolveBannerText surfaces the same error when called with a banned key.
  for _, key := range []string{"text", "config"} {
    if _, err := shared.BannerResolveBannerText(map[string]any{key: "banner.config.cjs"}, t.TempDir(), ""); err == nil || !strings.Contains(err.Error(), `unsupported key "`+key+`"`) {
      t.Fatalf("resolveBannerText should reject %q, got %v", key, err)
    }
  }

  // Multiple unsupported keys must report the lexicographically smallest key
  // deterministically rather than depending on Go map iteration order.
  for range 20 {
    err := bannerValidateBannerConfig(map[string]any{"zebra": 1, "alpha": 2, "text": 3})
    if err == nil || !strings.Contains(err.Error(), `unsupported key "alpha"`) {
      t.Fatalf("multi-key rejection must deterministically report alpha, got %v", err)
    }
  }
}
