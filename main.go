//go:build windows

package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

//go:embed PakTrack.html
var embeddedHTML []byte

const (
	idleShutdownTimeout = 10 * time.Minute
	attachParentProcess = ^uint32(0)
	mbOK                = 0x00000000
	mbIconError         = 0x00000010
	swShowNormal        = 1
)

var (
	kernel32DLL       = windows.NewLazySystemDLL("kernel32.dll")
	user32DLL         = windows.NewLazySystemDLL("user32.dll")
	procAttachConsole = kernel32DLL.NewProc("AttachConsole")
	procMessageBoxW   = user32DLL.NewProc("MessageBoxW")
	procShellExecuteW = shell32DLL.NewProc("ShellExecuteW")
)

func ensureCLIStdout() {
	h, err := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE)
	if err == nil && h != 0 && h != windows.InvalidHandle {
		if ft, err := windows.GetFileType(h); err == nil && ft != windows.FILE_TYPE_UNKNOWN {
			return
		}
	}
	r, _, _ := procAttachConsole.Call(uintptr(attachParentProcess))
	if r == 0 {
		return
	}
	if conOut, err := os.OpenFile("CONOUT$", os.O_WRONLY, 0); err == nil {
		os.Stdout = conOut
	}
	if conErr, err := os.OpenFile("CONOUT$", os.O_WRONLY, 0); err == nil {
		os.Stderr = conErr
	}
}

func showErrorBox(msg string) {
	textPtr, err := windows.UTF16PtrFromString(msg)
	if err != nil {
		return
	}
	titlePtr, err := windows.UTF16PtrFromString("PakTrack")
	if err != nil {
		return
	}
	procMessageBoxW.Call(
		0,
		uintptr(unsafe.Pointer(textPtr)),
		uintptr(unsafe.Pointer(titlePtr)),
		mbOK|mbIconError,
	)
}

func openBrowser(url string) error {
	verbPtr, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	urlPtr, err := windows.UTF16PtrFromString(url)
	if err != nil {
		return err
	}
	r, _, callErr := procShellExecuteW.Call(
		0,
		uintptr(unsafe.Pointer(verbPtr)),
		uintptr(unsafe.Pointer(urlPtr)),
		0,
		0,
		swShowNormal,
	)
	if r <= 32 {
		if callErr != nil && !errors.Is(callErr, windows.ERROR_SUCCESS) {
			return fmt.Errorf("failed to open browser: %w", callErr)
		}
		return fmt.Errorf("failed to open browser (ShellExecute code %d)", r)
	}
	return nil
}

type launcherServer struct {
	host       string
	origin     string
	route      string
	html       []byte
	libraries  func() []string
	store      *recycleStore
	onActivity func()
}

func (s *launcherServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if s.onActivity != nil {
		s.onActivity()
	}

	hdr := w.Header()
	hdr.Set("Cache-Control", "no-store")
	hdr.Set("Referrer-Policy", "no-referrer")
	hdr.Set("X-Frame-Options", "DENY")
	hdr.Set("X-Content-Type-Options", "nosniff")

	if r.Host != s.host {
		w.WriteHeader(http.StatusForbidden)
		return
	}

	rawPath := r.URL.RequestURI()
	if rawPath == s.route+"recycle" {
		if r.Method != http.MethodPost || r.Header.Get("Origin") != s.origin {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.WriteHeader(s.store.recycle(r.Header.Get("X-PakTrack-File")))
		return
	}

	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	switch rawPath {
	case s.route:
		hdr.Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(s.html)
	case s.route + "detect":
		hdr.Set("Content-Type", "application/json")
		result := scanLibraries(s.libraries(), s.store)
		writeScanJSON(w, result)
	case s.route + "alive":
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func writeScanJSON(w interface{ Write([]byte) (int, error) }, result *scanResult) error {
	if result == nil {
		_, err := w.Write([]byte("null"))
		return err
	}
	payload, err := json.Marshal(result)
	if err != nil {
		return err
	}
	_, err = w.Write(payload)
	return err
}

func runServe(testMode bool, testLibrary string, timeout time.Duration) error {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer ln.Close()

	host := ln.Addr().String()
	origin := "http://" + host
	routeToken, err := randomHex(16)
	if err != nil {
		return err
	}
	route := "/" + routeToken + "/"

	libsFn := discoverLibraries
	if testMode && testLibrary != "" {
		lib := testLibrary
		libsFn = func() []string { return []string{lib} }
	}

	activity := make(chan struct{}, 1)
	touch := func() {
		select {
		case activity <- struct{}{}:
		default:
		}
	}

	handler := &launcherServer{
		host:       host,
		origin:     origin,
		route:      route,
		html:       embeddedHTML,
		libraries:  libsFn,
		store:      newRecycleStore(),
		onActivity: touch,
	}

	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	serveErrCh := make(chan error, 1)
	go func() {
		err := srv.Serve(ln)
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		}
		serveErrCh <- err
	}()

	doneWatch := make(chan struct{})
	defer close(doneWatch)
	go func() {
		timer := time.NewTimer(timeout)
		defer timer.Stop()
		for {
			select {
			case <-doneWatch:
				return
			case <-activity:
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(timeout)
			case <-timer.C:
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				_ = srv.Shutdown(ctx)
				cancel()
				return
			}
		}
	}()

	launchURL := origin + route
	if testMode {
		ensureCLIStdout()
		if _, err := fmt.Fprintln(os.Stdout, launchURL); err != nil {
			_ = srv.Close()
			return err
		}
	} else {
		if err := openBrowser(launchURL); err != nil {
			_ = srv.Close()
			return err
		}
	}

	return <-serveErrCh
}

func main() {
	args := os.Args[1:]
	if len(args) > 0 && args[0] == "--scan" {
		ensureCLIStdout()
		var libs []string
		if len(args) > 1 && args[1] != "" {
			libs = []string{args[1]}
		} else {
			libs = discoverLibraries()
		}
		result := scanLibraries(libs, nil)
		if err := writeScanJSON(os.Stdout, result); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}

	testMode := len(args) > 0 && args[0] == "--test"
	var testLib string
	if testMode && len(args) > 1 {
		testLib = args[1]
	}

	if err := runServe(testMode, testLib, idleShutdownTimeout); err != nil {
		if len(args) > 0 {
			ensureCLIStdout()
			fmt.Fprintln(os.Stderr, err)
		} else {
			showErrorBox(err.Error())
		}
		os.Exit(1)
	}
}
