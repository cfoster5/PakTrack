//go:build windows

package main

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLauncherHTTPContract(t *testing.T) {
	lib, paks := setupTestPaks(t)
	modPath := filepath.Join(paks, "~mods", "demo.pak")
	if err := os.WriteFile(modPath, []byte("12345"), 0o644); err != nil {
		t.Fatal(err)
	}

	store := newRecycleStore()
	store.recycleFn = func(path string) error {
		return os.Remove(path)
	}

	const (
		host   = "127.0.0.1:41234"
		origin = "http://" + host
		route  = "/abcdef0123456789abcdef0123456789/"
	)

	h := &launcherServer{
		host:      host,
		origin:    origin,
		route:     route,
		html:      []byte("<!doctype html><title>PakTrack</title>"),
		libraries: func() []string { return []string{lib} },
		store:     store,
	}

	doReq := func(method, target, reqHost, reqOrigin, fileToken string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, target, nil)
		req.Host = reqHost
		if reqOrigin != "" {
			req.Header.Set("Origin", reqOrigin)
		}
		if fileToken != "" {
			req.Header.Set("X-PakTrack-File", fileToken)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// Wrong Host rejected (DNS rebinding protection).
	if rec := doReq(http.MethodGet, route, "evil.example:41234", "", ""); rec.Code != http.StatusForbidden {
		t.Fatalf("wrong host status = %d, want 403", rec.Code)
	}

	// GET root route serves HTML + security headers.
	rec := doReq(http.MethodGet, route, host, "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET route status = %d, want 200", rec.Code)
	}
	if rec.Header().Get("Cache-Control") != "no-store" ||
		rec.Header().Get("Referrer-Policy") != "no-referrer" ||
		rec.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatalf("missing security headers: %v", rec.Header())
	}
	if !strings.Contains(rec.Body.String(), "PakTrack") {
		t.Fatalf("unexpected HTML body: %q", rec.Body.String())
	}

	// GET alive returns 204.
	if rec := doReq(http.MethodGet, route+"alive", host, "", ""); rec.Code != http.StatusNoContent {
		t.Fatalf("GET alive status = %d, want 204", rec.Code)
	}

	// Unknown route returns 404.
	if rec := doReq(http.MethodGet, "/wrong/", host, "", ""); rec.Code != http.StatusNotFound {
		t.Fatalf("wrong route status = %d, want 404", rec.Code)
	}

	// POST to non-recycle returns 405.
	if rec := doReq(http.MethodPost, route+"detect", host, origin, ""); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST detect status = %d, want 405", rec.Code)
	}

	// GET detect returns JSON with token.
	rec = doReq(http.MethodGet, route+"detect", host, "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET detect status = %d, want 200", rec.Code)
	}
	var scanned scanResult
	if err := json.Unmarshal(rec.Body.Bytes(), &scanned); err != nil {
		t.Fatalf("unmarshal detect response: %v", err)
	}
	if scanned.Root != paks || len(scanned.Files) != 1 || scanned.Files[0].RecycleToken == nil {
		t.Fatalf("unexpected detect response: %+v", scanned)
	}
	tok := *scanned.Files[0].RecycleToken

	// Cross-origin recycle rejected with 403 (and must NOT consume token!).
	if rec := doReq(http.MethodPost, route+"recycle", host, "https://example.org", tok); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-origin recycle status = %d, want 403", rec.Code)
	}

	// Same-origin recycle succeeds with 204.
	if rec := doReq(http.MethodPost, route+"recycle", host, origin, tok); rec.Code != http.StatusNoContent {
		t.Fatalf("same-origin recycle status = %d, want 204", rec.Code)
	}

	// Replay returns 409.
	if rec := doReq(http.MethodPost, route+"recycle", host, origin, tok); rec.Code != http.StatusConflict {
		t.Fatalf("replay recycle status = %d, want 409", rec.Code)
	}
}

func TestWindowsGUIBinaryCLIContract(t *testing.T) {
	exePath := filepath.Join(t.TempDir(), "PakTrack-test.exe")
	buildCmd := exec.Command("go", "build", "-ldflags=-H=windowsgui", "-o", exePath, ".")
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("go build -H=windowsgui failed: %v\n%s", err, string(out))
	}

	// 1. --scan on empty temp dir returns JSON null.
	emptyLib := t.TempDir()
	out, err := exec.Command(exePath, "--scan", emptyLib).Output()
	if err != nil {
		t.Fatalf("--scan empty failed: %v", err)
	}
	if strings.TrimSpace(string(out)) != "null" {
		t.Fatalf("--scan empty = %q, want null", string(out))
	}

	// 2. --scan on populated temp dir returns JSON with no dead recycle tokens.
	lib, paks := setupTestPaks(t)
	if err := os.WriteFile(filepath.Join(paks, "~mods", "smoke.pak"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	out, err = exec.Command(exePath, "--scan", lib).Output()
	if err != nil {
		t.Fatalf("--scan populated failed: %v", err)
	}
	var scanned scanResult
	if err := json.Unmarshal(out, &scanned); err != nil {
		t.Fatalf("unmarshal --scan output %q: %v", string(out), err)
	}
	if scanned.Root != paks || len(scanned.Files) != 1 || scanned.Files[0].Size != 5 {
		t.Fatalf("unexpected --scan output: %+v", scanned)
	}
	if scanned.Files[0].RecycleToken != nil {
		t.Fatalf("--scan must not emit dead recycle tokens, got %q", *scanned.Files[0].RecycleToken)
	}

	// 3. --test on windowsgui build prints loopback URL to stdout and serves routes.
	cmd := exec.Command(exePath, "--test", lib)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})

	lineCh := make(chan string, 1)
	go func() {
		r := bufio.NewReader(stdout)
		line, _ := r.ReadString('\n')
		lineCh <- strings.TrimSpace(line)
	}()

	var url string
	select {
	case url = <-lineCh:
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for --test URL on stdout")
	}
	if !strings.HasPrefix(url, "http://127.0.0.1:") || !strings.HasSuffix(url, "/") {
		t.Fatalf("unexpected --test URL: %q", url)
	}

	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(url + "alive")
	if err != nil {
		t.Fatalf("GET alive failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("GET alive status = %d, want 204", resp.StatusCode)
	}

	resp, err = client.Get(url + "detect")
	if err != nil {
		t.Fatalf("GET detect failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET detect status = %d, want 200", resp.StatusCode)
	}
	var live scanResult
	if err := json.Unmarshal(body, &live); err != nil {
		t.Fatalf("unmarshal live detect: %v", err)
	}
	if live.Root != paks || len(live.Files) != 1 || live.Files[0].RecycleToken == nil {
		t.Fatalf("unexpected live detect response: %+v", live)
	}
}
