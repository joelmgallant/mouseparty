package main

// The control server: another program on this Mac (a run-of-show page's server, say) plays a
// file and stops, when Settings > Network lets it. 127.0.0.1 only, in the app's process (never
// the boxed site's), and every request carries controlHeader: a web page can't send a custom
// header here without a CORS preflight, which is never answered, so no page can drive it.

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	controlPortDefault = 8764            // beside the guests' 8765
	controlHeader      = "X-Mouse-Party" // "1" on every request
	controlBodyMax     = 4 << 10
)

// controlPort: the party file's control_port, or the default
func (a *App) controlPort() int {
	if p := int(a.cfg.ControlPort); p > 0 && p < 65536 {
		return p
	}
	return controlPortDefault
}

// controlHandler: POST /play {"path", "loop"} and POST /stop
func (a *App) controlHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /play", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Path string `json:"path"`
			Loop bool   `json:"loop"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, controlBodyMax)).Decode(&req); err != nil {
			controlAnswer(w, controlResult{400, "not a play request: " + err.Error()})
			return
		}
		controlAnswer(w, a.controlPlayPath(req.Path, req.Loop))
	})
	mux.HandleFunc("POST /stop", func(w http.ResponseWriter, r *http.Request) {
		var res controlResult
		a.wait(func() { res = a.controlStop() })
		controlAnswer(w, res)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A DNS-rebinding page reaches 127.0.0.1 under its own name, and is same-origin there, so
		// it could send the header: the Host must name this Mac's loopback address too
		if host, ok := controlHostOK(r.Host); !ok {
			controlAnswer(w, controlResult{403, "not this Mac's address: " + host})
			return
		}
		if r.Header.Get(controlHeader) != "1" {
			controlAnswer(w, controlResult{403, "missing the " + controlHeader + " header"})
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// controlPlayPath: a file named by another program, checked as a stranger's drop is and looked at
// (off the app's goroutine: ffmpeg reads it), then played
func (a *App) controlPlayPath(path string, loop bool) controlResult {
	if !filepath.IsAbs(path) {
		return controlResult{404, "not an absolute path: " + path}
	}
	path = filepath.Clean(path)
	if st, err := os.Stat(path); err != nil || !st.Mode().IsRegular() {
		return controlResult{404, "no such file: " + path}
	}
	if !shareable(path) {
		return controlResult{404, "not something Mouse Party plays: " + filepath.Base(path)}
	}
	var it *Item
	locked := false
	a.wait(func() {
		locked = a.locked
		if i := slices.IndexFunc(a.cfg.Queue, func(row *Item) bool { return filepath.Clean(row.Path) == path }); i >= 0 {
			it = a.cfg.Queue[i]
		}
	})
	if locked {
		return controlResult{423, "the party is locked: open it with its passcode first"}
	}
	if it == nil {
		if it = fileItem(path, a.log); it == nil {
			return controlResult{404, "not something Mouse Party plays: " + filepath.Base(path)}
		}
	}
	var res controlResult
	a.wait(func() { res = a.controlPlayItem(it, loop) })
	return res
}

// controlHostOK: the host name of a request's Host (its port taken off), and whether it's this
// Mac's loopback name
func controlHostOK(hostport string) (string, bool) {
	host, _, err := net.SplitHostPort(hostport)
	if err != nil {
		host = hostport
	}
	return host, strings.EqualFold(host, "127.0.0.1") || strings.EqualFold(host, "localhost")
}

func controlAnswer(w http.ResponseWriter, res controlResult) {
	key := "status"
	if res.Status >= 400 {
		key = "error"
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.Status)
	json.NewEncoder(w).Encode(map[string]string{key: res.Text})
}

// startControl listens on 127.0.0.1 at the control port when the party file says to; "" or why
// it can't. On the app's goroutine.
func (a *App) startControl() string {
	if a.control != nil || !a.cfg.Control || a.locked {
		return ""
	}
	port := a.controlPort()
	if port == httpPort || port == icePort {
		return fmt.Sprintf("The control port can't be %d: guests' page uses %d and its media %d; set control_port in Edit as Text", port, httpPort, icePort)
	}
	l, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return fmt.Sprintf("Another program has 127.0.0.1:%d, the control port: quit it, or set control_port in Edit as Text (%v)", port, err)
	}
	srv := &http.Server{Handler: a.controlHandler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second}
	a.control = srv
	go srv.Serve(l)
	a.log(fmt.Sprintf("Other apps on this Mac can play and stop at 127.0.0.1:%d", port))
	return ""
}

// stopControl: the control server closed. On the app's goroutine (Close waits for no handler,
// so one waiting on this goroutine can't hold it up).
func (a *App) stopControl() {
	if a.control != nil {
		a.control.Close()
		a.control = nil
	}
}
