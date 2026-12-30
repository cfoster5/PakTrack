package main

import (
	"archive/zip"
	"bytes"
	"io"
	"os"
	"testing"
)

// Run with the package built by package.ps1. Source-only tests need just the HTML.
func TestReleaseContents(t *testing.T) {
	z, err := zip.OpenReader("PakTrack.zip")
	if os.IsNotExist(err) {
		t.Skip("package.ps1 has not built a ZIP yet")
	}
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	if len(z.File) != 2 {
		t.Fatalf("unexpected release contents: %d entries", len(z.File))
	}
	for _, name := range []string{"PakTrack.exe", "PakTrack.html"} {
		f, err := z.Open(name)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(f)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		want, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("rebuild the release: %s differs in ZIP", name)
		}
	}
}
