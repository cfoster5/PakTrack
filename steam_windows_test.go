//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestParseLibraryFoldersVDF(t *testing.T) {
	vdf := `
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
	}
	"1"
	{
		"path"		"D:\\Games\\SteamLibrary"
	}
	"2"		"E:\\LegacySteam"
}
`
	got := parseLibraryFoldersVDF(vdf)
	want := []string{
		`C:\Program Files (x86)\Steam`,
		`D:\Games\SteamLibrary`,
		`E:\LegacySteam`,
	}
	if len(got) != len(want) {
		t.Fatalf("got %d libraries (%v), want %d (%v)", len(got), got, len(want), want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("lib[%d] = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestParseInstallDirACF(t *testing.T) {
	cases := []struct {
		name string
		acf  string
		want string
	}{
		{"normal", `"installdir" "Custom Name"`, "Custom Name"},
		{"caseInsensitive", `"InstallDir"		"Ready Or Not"`, "Ready Or Not"},
		{"dotPrefix", `"installdir" ".hidden"`, ""},
		{"dotDot", `"installdir" ".."`, ""},
		{"slash", `"installdir" "a/b"`, ""},
		{"backslash", `"installdir" "a\b"`, ""},
		{"colon", `"installdir" "C:foo"`, ""},
		{"missing", `"appid" "1144200"`, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseInstallDirACF(tc.acf); got != tc.want {
				t.Errorf("parseInstallDirACF(%q) = %q, want %q", tc.acf, got, tc.want)
			}
		})
	}
}

func TestCandidatePaksDirsPrefersActiveManifest(t *testing.T) {
	abandonedLib := filepath.Join(t.TempDir(), "OldSteam")
	activeLib := filepath.Join(t.TempDir(), "ActiveSteam")

	abandonedPaks := filepath.Join(abandonedLib, "steamapps", "common", "Ready Or Not", "ReadyOrNot", "Content", "Paks")
	activePaks := filepath.Join(activeLib, "steamapps", "common", "RoN Custom", "ReadyOrNot", "Content", "Paks")
	if err := os.MkdirAll(abandonedPaks, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(activePaks, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(abandonedPaks, "leftover.pak"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(activePaks, "active.pak"), []byte("newmod"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(
		filepath.Join(activeLib, "steamapps", "appmanifest_1144200.acf"),
		[]byte(`"AppState" { "installdir" "RoN Custom" }`),
		0o644,
	); err != nil {
		t.Fatal(err)
	}

	// Pass abandoned library FIRST; active manifest in second library must still win.
	res := scanLibraries([]string{abandonedLib, activeLib, abandonedLib}, nil)
	if res == nil {
		t.Fatal("expected scan result, got nil")
	}
	if res.Root != activePaks {
		t.Fatalf("root = %q, want active manifest root %q", res.Root, activePaks)
	}
	if len(res.Files) != 1 || res.Files[0].Name != "active.pak" || res.Files[0].Size != 6 {
		t.Fatalf("unexpected files: %+v", res.Files)
	}
	if res.Files[0].RecycleToken != nil {
		t.Fatalf("expected nil recycleToken when store is nil (--scan), got %q", *res.Files[0].RecycleToken)
	}
}

func TestScanLibrariesEmptyAndReparseSubdir(t *testing.T) {
	lib := t.TempDir()
	if res := scanLibraries([]string{lib}, nil); res != nil {
		t.Fatalf("expected nil for empty library, got %+v", res)
	}

	paks := filepath.Join(lib, "steamapps", "common", "Ready Or Not", "ReadyOrNot", "Content", "Paks")
	modsDir := filepath.Join(paks, "~mods")
	outsideDir := filepath.Join(t.TempDir(), "outside")
	if err := os.MkdirAll(modsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outsideDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(modsDir, "demo.pak"), []byte("12345"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outsideDir, "secret.pak"), []byte("outside"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Create a directory junction inside Paks pointing outside; scanner must skip it.
	junction := filepath.Join(paks, "linked_sub")
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", junction, outsideDir).CombinedOutput(); err != nil {
		t.Fatalf("mklink /J failed: %v (%s)", err, string(out))
	}

	store := newRecycleStore()
	res := scanLibraries([]string{lib}, store)
	if res == nil {
		t.Fatal("expected scan result")
	}
	if len(res.Files) != 1 {
		t.Fatalf("expected exactly 1 file (junction skipped), got %+v", res.Files)
	}
	if res.Files[0].Path != "~mods/demo.pak" {
		t.Errorf("Path = %q, want ~mods/demo.pak", res.Files[0].Path)
	}
	if res.Files[0].RecycleToken == nil || *res.Files[0].RecycleToken == "" {
		t.Errorf("expected non-empty recycle token for eligible mod")
	}
}
