//go:build windows

package main

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

func setupTestPaks(t *testing.T) (lib string, paks string) {
	t.Helper()
	lib = t.TempDir()
	paks = filepath.Join(lib, "steamapps", "common", "Ready Or Not", "ReadyOrNot", "Content", "Paks")
	if err := os.MkdirAll(filepath.Join(paks, "~mods"), 0o755); err != nil {
		t.Fatal(err)
	}
	return lib, paks
}

func TestStockAndProtectedFilesReceiveNoToken(t *testing.T) {
	lib, paks := setupTestPaks(t)

	files := map[string]string{
		"pakchunk0-Windows.pak":                "stock",
		"pakchunk0-WindowsNoEditor.pak":        "stock-ue4",
		"pakchunk0-WindowsClient.pak":          "stock-client",
		"pakchunk12-WindowsNoEditor_0_P.pak":   "stock-patch",
		"pakchunk2-WindowsClient.pak.disabled": "stock-disabled",
		"signed.pak":                           "signed-mod",
		"signed.sig":                           "sig",
		"signed_disabled.pak.disabled":         "signed-dis",
		"signed_disabled.sig":                  "sig",
		"readonly.pak":                         "ro",
		"~mods/eligible.pak":                   "ok",
		"~mods/eligible.pak.disabled":          "ok-disabled",
	}
	for rel, content := range files {
		full := filepath.Join(paks, filepath.FromSlash(rel))
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	// Mark readonly.pak read-only.
	roPath := filepath.Join(paks, "readonly.pak")
	if err := os.Chmod(roPath, 0o444); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(roPath, 0o644) })

	// Create a hard link to another file.
	hardlinkTarget := filepath.Join(t.TempDir(), "target.pak")
	if err := os.WriteFile(hardlinkTarget, []byte("shared"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(hardlinkTarget, filepath.Join(paks, "hardlinked.pak")); err != nil {
		t.Fatal(err)
	}

	store := newRecycleStore()
	res := scanLibraries([]string{lib}, store)
	if res == nil {
		t.Fatal("expected scan result")
	}

	tokensByPath := make(map[string]*string)
	for _, f := range res.Files {
		tokensByPath[f.Path] = f.RecycleToken
	}

	mustBeNil := []string{
		"pakchunk0-Windows.pak",
		"pakchunk0-WindowsNoEditor.pak",
		"pakchunk0-WindowsClient.pak",
		"pakchunk12-WindowsNoEditor_0_P.pak",
		"pakchunk2-WindowsClient.pak.disabled",
		"signed.pak",
		"signed.sig",
		"signed_disabled.pak.disabled",
		"signed_disabled.sig",
		"readonly.pak",
		"hardlinked.pak",
	}
	for _, rel := range mustBeNil {
		tok, exists := tokensByPath[rel]
		if !exists {
			t.Errorf("expected %q to appear in scan files", rel)
			continue
		}
		if tok != nil {
			t.Errorf("expected nil recycleToken for protected file %q, got %q", rel, *tok)
		}
	}

	for _, rel := range []string{"~mods/eligible.pak", "~mods/eligible.pak.disabled"} {
		tok := tokensByPath[rel]
		if tok == nil || *tok == "" {
			t.Errorf("expected non-empty recycleToken for eligible mod %q", rel)
		}
	}
}

func TestRecycleOneTimeAndIdentityValidation(t *testing.T) {
	lib, paks := setupTestPaks(t)
	modA := filepath.Join(paks, "~mods", "modA.pak")
	modB := filepath.Join(paks, "~mods", "modB.pak")
	modC := filepath.Join(paks, "~mods", "modC.pak")
	for _, p := range []string{modA, modB, modC} {
		if err := os.WriteFile(p, []byte("payload"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	var calls atomic.Int32
	store := newRecycleStore()
	store.recycleFn = func(path string) error {
		calls.Add(1)
		return os.Remove(path)
	}

	res := scanLibraries([]string{lib}, store)
	tokenOf := func(rel string) string {
		for _, f := range res.Files {
			if f.Path == rel && f.RecycleToken != nil {
				return *f.RecycleToken
			}
		}
		t.Fatalf("missing token for %s", rel)
		return ""
	}

	tokA := tokenOf("~mods/modA.pak")
	tokB := tokenOf("~mods/modB.pak")
	tokC := tokenOf("~mods/modC.pak")

	// Arbitrary path / unknown token must return 409.
	if st := store.recycle("../modA.pak"); st != http.StatusConflict {
		t.Fatalf("arbitrary path status = %d, want 409", st)
	}
	if st := store.recycle(""); st != http.StatusConflict {
		t.Fatalf("empty token status = %d, want 409", st)
	}

	// Modifying file before recycle must fail identity revalidation (409) and never call recycleFn.
	f, err := os.OpenFile(modB, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString("changed")
	_ = f.Close()
	if st := store.recycle(tokB); st != http.StatusConflict {
		t.Fatalf("modified file status = %d, want 409", st)
	}
	if calls.Load() != 0 {
		t.Fatalf("recycleFn should not be called for modified file")
	}

	// Adding a .sig companion before recycle must fail revalidation (409).
	if err := os.WriteFile(filepath.Join(paks, "~mods", "modC.sig"), []byte("sig"), 0o644); err != nil {
		t.Fatal(err)
	}
	if st := store.recycle(tokC); st != http.StatusConflict {
		t.Fatalf("newly-signed file status = %d, want 409", st)
	}
	if calls.Load() != 0 {
		t.Fatalf("recycleFn should not be called for newly-signed file")
	}

	// Concurrent requests racing on the same one-time token: exactly one 204, all others 409.
	const workers = 8
	var wg sync.WaitGroup
	var okCount, conflictCount atomic.Int32
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			switch store.recycle(tokA) {
			case http.StatusNoContent:
				okCount.Add(1)
			case http.StatusConflict:
				conflictCount.Add(1)
			default:
				t.Errorf("unexpected status")
			}
		}()
	}
	wg.Wait()

	if okCount.Load() != 1 || conflictCount.Load() != workers-1 || calls.Load() != 1 {
		t.Fatalf("race results: ok=%d conflict=%d calls=%d", okCount.Load(), conflictCount.Load(), calls.Load())
	}
}

func TestRecycleRejectsJunctionSwap(t *testing.T) {
	lib, paks := setupTestPaks(t)
	sub := filepath.Join(paks, "swapdir")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	mod := filepath.Join(sub, "mod.pak")
	if err := os.WriteFile(mod, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}

	called := false
	store := newRecycleStore()
	store.recycleFn = func(path string) error {
		called = true
		return os.Remove(path)
	}

	res := scanLibraries([]string{lib}, store)
	tok := *res.Files[0].RecycleToken

	// Replace swapdir with a junction pointing outside Paks containing a same-name file.
	outside := filepath.Join(t.TempDir(), "outside")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "mod.pak"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(sub); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", sub, outside).CombinedOutput(); err != nil {
		t.Fatalf("mklink /J failed: %v (%s)", err, string(out))
	}

	if st := store.recycle(tok); st != http.StatusConflict {
		t.Fatalf("junction-swapped recycle status = %d, want 409", st)
	}
	if called {
		t.Fatal("recycleFn must not be called when ancestor is a junction")
	}
}

func TestRecycleAbortAndFlags(t *testing.T) {
	// Ensure FOF_NOCONFIRMATION (0x0010) is NEVER set and required recycle/warning flags ARE set.
	if (recycleOpFlags & 0x0010) != 0 {
		t.Fatal("FOF_NOCONFIRMATION must never be set")
	}
	if (recycleOpFlags & fofxRecycleOnDelete) == 0 {
		t.Fatal("FOFX_RECYCLEONDELETE must be set")
	}
	if (recycleOpFlags & fofWantNukeWarning) == 0 {
		t.Fatal("FOF_WANTNUKEWARNING must be set")
	}

	lib, paks := setupTestPaks(t)
	mod := filepath.Join(paks, "~mods", "aborted.pak")
	if err := os.WriteFile(mod, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}

	store := newRecycleStore()
	store.recycleFn = func(path string) error {
		return errRecycleAborted
	}
	res := scanLibraries([]string{lib}, store)
	tok := *res.Files[0].RecycleToken
	if st := store.recycle(tok); st != http.StatusConflict {
		t.Fatalf("aborted recycle status = %d, want 409", st)
	}
	if _, err := os.Stat(mod); err != nil {
		t.Fatalf("file should still exist after abort: %v", err)
	}
}
