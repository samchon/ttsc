package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// TestGenericAwaitReleaseObservesOwnedFiles Verifies a held transform follows
// actual release, owner withdrawal and filesystem failures.
//
// The barrier publishes the native read before its caller changes source. The
// caller must release or withdraw that hold and join it before input cleanup.
//
// 1. Release an existing or genuinely pending hold through a regular file. The
//    pending one pauses until it is released, and its pause plays the caller.
// 2. Withdraw a published barrier and preserve its actual absence cause.
// 3. Refuse nonregular release paths and preserve publication/parent failures,
//    including removal of unpublished staging files after rename failure.
//
// @evidence contracts/testing.md#behavioral-verification Calls genericAwaitRelease against real temporary files and observes its published barrier while the hold pauses. Release and withdrawal supply actual outcomes.
// @evidence contracts/testing.md#independent-expectations The caller writes or removes distinct literal paths after observing the real barrier; errors.As/Is check original filesystem failure identity rather than a duration or source shape.
// @evidence contracts/testing.md#distinguishing-cases Already released, pending release, withdrawn barrier, missing config, nonregular release, blocked release parent, failed barrier creation and failed rename without leftover staging remain independent subcases.
// @evidence contracts/testing.md#execution-ownership The normal standalone fixture Go population runs these portable filesystem cases in one process without building or launching another compiler or transform producer. The pause is an argument, so no case waits for time. The explicitly invoked retained dependency-witness test owns the real JS/native connection.
func TestGenericAwaitReleaseObservesOwnedFiles(t *testing.T) {
	neverPauses := func(t *testing.T) func() {
		return func() { t.Fatal("the hold paused without anything to wait for") }
	}
	t.Run("missing configuration", func(t *testing.T) {
		if err := genericAwaitRelease(map[string]any{}, neverPauses(t)); err == nil {
			t.Fatal("missing barrier/release accepted")
		}
	})
	t.Run("existing release", func(t *testing.T) {
		root := t.TempDir()
		barrier, release := filepath.Join(root, "barrier"), filepath.Join(root, "release")
		if err := os.WriteFile(release, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := genericAwaitRelease(map[string]any{"barrier": barrier, "release": release}, neverPauses(t)); err != nil {
			t.Fatal(err)
		}
		if info, err := os.Stat(barrier); err != nil || !info.Mode().IsRegular() {
			t.Fatalf("barrier publication = %v, %v", info, err)
		}
	})
	for _, withdraw := range []bool{false, true} {
		name := "pending release"
		if withdraw {
			name = "withdrawn barrier"
		}
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			barrier, release := filepath.Join(root, "barrier"), filepath.Join(root, "release")
			pauses := 0
			result := genericAwaitRelease(map[string]any{"barrier": barrier, "release": release}, func() {
				pauses++
				if _, err := os.Stat(barrier); err != nil {
					t.Fatalf("the hold paused without its barrier: %v", err)
				}
				// The hold looks again after each pause until something changed.
				if pauses < 3 {
					return
				}
				if withdraw {
					if err := os.Remove(barrier); err != nil {
						t.Fatal(err)
					}
				} else if err := os.WriteFile(release, nil, 0o600); err != nil {
					t.Fatal(err)
				}
			})
			if pauses != 3 {
				t.Fatalf("the hold paused %d times, want 3", pauses)
			}
			if withdraw {
				if !errors.Is(result, os.ErrNotExist) {
					t.Fatalf("withdrawal lost filesystem cause: %v", result)
				}
			} else if result != nil {
				t.Fatal(result)
			}
		})
	}
	t.Run("nonregular release", func(t *testing.T) {
		root := t.TempDir()
		release := filepath.Join(root, "release")
		if err := os.Mkdir(release, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := genericAwaitRelease(map[string]any{"barrier": filepath.Join(root, "barrier"), "release": release}, neverPauses(t)); err == nil {
			t.Fatal("directory accepted as release")
		}
	})
	t.Run("failed publication preserves barrier and removes staging", func(t *testing.T) {
		root := t.TempDir()
		barrier := filepath.Join(root, "barrier")
		if err := os.Mkdir(barrier, 0o700); err != nil {
			t.Fatal(err)
		}
		err := genericAwaitRelease(map[string]any{"barrier": barrier, "release": filepath.Join(root, "release")}, neverPauses(t))
		var linkError *os.LinkError
		if !errors.As(err, &linkError) || linkError.New != barrier {
			t.Fatalf("publication failure lost original rename cause: %v", err)
		}
		entries, err := os.ReadDir(root)
		if err != nil || len(entries) != 1 || entries[0].Name() != "barrier" || !entries[0].IsDir() {
			t.Fatalf("publication failure changed owner files: %v, %v", entries, err)
		}
	})
	t.Run("actual publication and parent failures", func(t *testing.T) {
		root := t.TempDir()
		blocker := filepath.Join(root, "regular-file")
		if err := os.WriteFile(blocker, []byte("original"), 0o600); err != nil {
			t.Fatal(err)
		}
		barrier := filepath.Join(blocker, "barrier")
		err := genericAwaitRelease(map[string]any{"barrier": barrier, "release": filepath.Join(root, "release")}, neverPauses(t))
		var pathError *os.PathError
		if !errors.As(err, &pathError) || filepath.Dir(pathError.Path) != blocker {
			t.Fatalf("publication cause = %v", err)
		}
		if err := genericAwaitRelease(map[string]any{"barrier": filepath.Join(root, "barrier"), "release": filepath.Join(blocker, "release")}, neverPauses(t)); err == nil {
			t.Fatal("regular parent accepted")
		}
		if data, err := os.ReadFile(blocker); err != nil || string(data) != "original" {
			t.Fatalf("original blocker changed: %q, %v", data, err)
		}
	})
}
