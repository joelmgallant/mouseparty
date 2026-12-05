package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// A loop play's file repeats inside one ffmpeg run (no stand-by card at the seam), and a
// song isn't cut at its length then; a plain play is as before
func TestLoopedFileRepeatsInOneRun(t *testing.T) {
	ffmpeg := findTool("ffmpeg")
	if ffmpeg == "" {
		t.Skip("needs ffmpeg")
	}
	song := filepath.Join(t.TempDir(), "song.mka")
	if out, err := exec.Command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=2", "-c:a", "libopus", "-f", "matroska", song).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	o := StreamOpts{URL: "rtsp://127.0.0.1:1/live", Bitrate: "2500k", Preset: "veryfast", Loop: true}
	args, temps := movieCommand(song, 0, 2, 0, 0, Burn{TextTrack: -1, ImageTrack: -1}, o)
	removeAll(temps)
	i := slices.Index(args, "-i")
	if i < 3 || !slices.Equal(args[i-3:i+2], []string{"-stream_loop", "-1", "-re", "-i", song}) {
		t.Fatalf("not looped before its input: %q", args)
	}
	if slices.Contains(args, "-t") {
		t.Errorf("a looped song is cut at its length: %q", args)
	}

	o.Loop = false
	args, temps = movieCommand(song, 0, 2, 0, 0, Burn{TextTrack: -1, ImageTrack: -1}, o)
	removeAll(temps)
	if slices.Contains(args, "-stream_loop") || !slices.Contains(args, "-t") {
		t.Errorf("a plain play changed: %q", args)
	}
}

// Another program plays a file: its row added once, at once with no countdown, from the top
// even where it was stopped before, round and round when looped; once, it plays through and
// the party goes quiet; Stop stops it; a locked party refuses
func TestControlPlay(t *testing.T) {
	if findTool("mediamtx") == "" || findTool("ffmpeg") == "" {
		t.Skip("needs mediamtx and ffmpeg")
	}
	tempHome(t)
	dir := t.TempDir()
	var clips []string
	for i, tone := range []int{440, 660} {
		clip := filepath.Join(dir, fmt.Sprintf("track.%d.mkv", i+1))
		out, err := exec.Command(findTool("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x240:r=30:d=4",
			"-f", "lavfi", "-i", fmt.Sprintf("sine=f=%d:d=4", tone), "-c:v", "libx264", "-c:a", "libopus", clip).CombinedOutput()
		if err != nil {
			t.Fatal(err, string(out))
		}
		clips = append(clips, clip)
	}
	a := testApp(t)
	a.wait(func() { a.cfg.Countdown = 5 }) // a control play skips it
	until := func(what string, seconds int, ok func() bool) {
		t.Helper()
		for end := time.Now().Add(time.Duration(seconds) * time.Second); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
			if ok() {
				return
			}
		}
		t.Fatalf("never: %s (%+v)", what, a.GetView())
	}
	var state func() string
	state = func() (s string) { a.wait(func() { s = a.state() }); return }
	play := func(path string, loop bool) controlResult {
		t.Helper()
		it := fileItem(path, a.log)
		if it == nil {
			t.Fatal("fileItem refused", path)
		}
		var res controlResult
		a.wait(func() { res = a.controlPlayItem(it, loop) })
		return res
	}
	playedTo := func() (s float64) { a.wait(func() { s = a.playedTo() }); return }

	if res := play(clips[0], true); res.Status != 202 || res.Text != "starting" {
		t.Fatalf("not hosting yet: %+v", res)
	}
	until("hosting, and the first looping", 30, func() bool { return state() == "movie" })
	a.wait(func() {
		if len(a.cfg.Queue) != 1 || a.cfg.Position != 0 || a.mode != playLoop {
			t.Fatalf("rows %d, position %d, mode %q", len(a.cfg.Queue), a.cfg.Position, a.mode)
		}
		if !a.countdownEnd.IsZero() {
			t.Error("a control play counted down")
		}
	})
	until("near its end", 10, func() bool { return playedTo() > 3 })
	until("round again, the same row", 10, func() bool { return state() == "movie" && playedTo() < 2 })
	a.wait(func() {
		if a.cfg.Position != 0 || a.current == nil || a.current.Path != clips[0] {
			t.Fatalf("the loop moved on: position %d", a.cfg.Position)
		}
	})

	a.wait(func() { a.cfg.Queue[0].Paused = 2 }) // stopped there once: a control play starts from the top anyway
	if res := play(clips[0], true); res.Status != 200 {
		t.Fatalf("the same file again: %+v", res)
	}
	until("restarted", 10, func() bool { return state() == "movie" })
	a.wait(func() {
		if len(a.cfg.Queue) != 1 {
			t.Fatalf("the same file was added twice: %d rows", len(a.cfg.Queue))
		}
	})
	if strings.Contains(a.LogText(), "Playing on from") {
		t.Error("a control play started where the row was stopped before")
	}

	next := fileItem(clips[1], a.log) // a row after it: once must not carry on to it
	a.wait(func() { a.editQueue(func(q []*Item) []*Item { return append(q, next) }, nil) })
	if res := play(clips[0], false); res.Status != 200 {
		t.Fatalf("once: %+v", res)
	}
	until("the once play on", 10, func() bool {
		var m playMode
		a.wait(func() { m = a.mode })
		return m == playOnce
	})
	until("quiet after it, the next row not played", 20, func() bool { return state() == "ready" })
	a.wait(func() {
		if a.playing || a.cfg.Position != 1 || a.mode != "" || len(a.cfg.Queue) != 2 {
			t.Fatalf("after a once: playing %v, position %d, mode %q, rows %d", a.playing, a.cfg.Position, a.mode, len(a.cfg.Queue))
		}
	})

	play(clips[1], true)
	until("looping again", 10, func() bool { return state() == "movie" })
	var res controlResult
	a.wait(func() { res = a.controlStop() })
	if res.Status != 200 || res.Text != "stopped" {
		t.Fatalf("stop: %+v", res)
	}
	until("stopped", 10, func() bool { return state() == "ready" })
	a.wait(func() {
		if a.mode != "" {
			t.Errorf("mode %q after Stop", a.mode)
		}
	})

	a.wait(func() { a.locked = true })
	if res := play(clips[1], true); res.Status != 423 {
		t.Errorf("a locked party played: %+v", res)
	}
	a.wait(func() { a.locked = false })
}

// A control play asked for while hosting is still starting (the link pending) waits for the
// link as the window's Play does, the latest request winning with its own mode
func TestControlPlayWhileLinking(t *testing.T) {
	if findTool("mediamtx") == "" || findTool("ffmpeg") == "" {
		t.Skip("needs mediamtx and ffmpeg")
	}
	tempHome(t)
	dir := t.TempDir()
	var clips []string
	for i, tone := range []int{440, 660} {
		clip := filepath.Join(dir, fmt.Sprintf("track.%d.mkv", i+1))
		out, err := exec.Command(findTool("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x240:r=30:d=4",
			"-f", "lavfi", "-i", fmt.Sprintf("sine=f=%d:d=4", tone), "-c:v", "libx264", "-c:a", "libopus", clip).CombinedOutput()
		if err != nil {
			t.Fatal(err, string(out))
		}
		clips = append(clips, clip)
	}
	a := testApp(t)
	a.wait(func() { a.cfg.Countdown = 5 }) // a control play skips it
	until := func(what string, seconds int, ok func() bool) {
		t.Helper()
		for end := time.Now().Add(time.Duration(seconds) * time.Second); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
			if ok() {
				return
			}
		}
		t.Fatalf("never: %s (%+v)", what, a.GetView())
	}
	var state func() string
	state = func() (s string) { a.wait(func() { s = a.state() }); return }
	item := func(path string) *Item {
		t.Helper()
		it := fileItem(path, a.log)
		if it == nil {
			t.Fatal("fileItem refused", path)
		}
		return it
	}
	first, second := item(clips[0]), item(clips[1])
	// hostReady arrives through a.do, so it can't run between the two requests in one step
	var one, two controlResult
	a.wait(func() {
		one = a.controlPlayItem(first, true)
		two = a.controlPlayItem(second, false)
	})
	if one.Status != 202 || one.Text != "starting" || two.Status != 202 || two.Text != "starting" {
		t.Fatalf("while linking: %+v then %+v", one, two)
	}
	until("hosting, and the latest request playing", 30, func() bool { return state() == "movie" })
	a.wait(func() {
		if a.current == nil || a.current.Path != clips[1] {
			t.Errorf("the first request won: %+v", a.current)
		}
	})
	until("the once play on", 10, func() bool {
		var m playMode
		a.wait(func() { m = a.mode })
		return m == playOnce
	})
	a.wait(func() { a.controlStop() })
	until("stopped", 10, func() bool { return state() == "ready" })
}

// A control play that's only asked for doesn't take the interrupted play's place from it: a
// movie stopped partway by a soundtrack keeps its place, a control play's own file keeps none
func TestControlPlayKeepsTheInterruptedPlace(t *testing.T) {
	tempHome(t)
	a := testApp(t)
	a.wait(func() {
		film := &Item{Path: "/x/film.mkv", Kind: "video", Duration: 600}
		a.current, a.phase = film, "movie"
		a.moviePos = &moviePos{seconds: 120, at: time.Now()}
		a.mode, a.nextMode, a.nextModePath = "", playLoop, "/x/tavern.mp3" // a control play pending
		a.keepPlace()
		if film.Paused < 119.5 {
			t.Errorf("the interrupted movie's place = %v, want about 120", film.Paused)
		}
		film.Paused = 0
		a.mode, a.modePath, a.nextMode, a.nextModePath = playLoop, "/x/film.mkv", "", "" // the film is itself a control play
		a.keepPlace()
		if film.Paused != 0 {
			t.Errorf("a control play kept a place: %v", film.Paused)
		}
		a.current, a.phase, a.mode, a.modePath = nil, "", "", ""
	})
}

// The control server answers only a request carrying its header, never a browser's preflight,
// and only for an absolute path to a file Mouse Party plays; a locked party refuses
func TestControlServerRefuses(t *testing.T) {
	tempHome(t)
	a := testApp(t)
	srv := httptest.NewServer(a.controlHandler())
	defer srv.Close()
	call := func(method, path, body string, header bool) (int, map[string]string, http.Header) {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		if header {
			req.Header.Set(controlHeader, "1")
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]string
		json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out, res.Header
	}
	dir := t.TempDir()
	song := filepath.Join(dir, "song.mp3")
	other := filepath.Join(dir, "notes.xyz")
	os.WriteFile(song, []byte("not really"), 0o644)
	os.WriteFile(other, []byte("x"), 0o644)
	play := func(path string) string {
		b, _ := json.Marshal(map[string]any{"path": path, "loop": true})
		return string(b)
	}

	// A DNS-rebinding page reaches 127.0.0.1 under its own name, so it can send the header: the
	// Host must be this Mac's loopback name too
	withHost := func(host string) int {
		t.Helper()
		req, _ := http.NewRequest("POST", srv.URL+"/stop", nil)
		req.Header.Set(controlHeader, "1")
		req.Host = host
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	for _, host := range []string{"evil.example", "evil.example:8764"} {
		if code := withHost(host); code != 403 {
			t.Errorf("foreign Host %q with the header: %d, want 403", host, code)
		}
	}
	if code := withHost("localhost"); code != 200 {
		t.Errorf("localhost Host with the header: %d, want 200", code)
	}

	if code, _, _ := call("POST", "/stop", "", false); code != 403 {
		t.Errorf("no header: %d", code)
	}
	code, _, h := call("OPTIONS", "/play", "", false)
	if code != 403 || h.Get("Access-Control-Allow-Origin") != "" || h.Get("Access-Control-Allow-Headers") != "" {
		t.Errorf("a preflight was answered: %d %v", code, h)
	}
	if code, out, _ := call("POST", "/play", "{", true); code != 400 || out["error"] == "" {
		t.Errorf("bad JSON: %d %v", code, out)
	}
	for _, path := range []string{"song.mp3", filepath.Join(dir, "gone.mp3"), other, dir} {
		if code, out, _ := call("POST", "/play", play(path), true); code != 404 || out["error"] == "" {
			t.Errorf("%s: %d %v", path, code, out)
		}
	}
	a.wait(func() { a.locked = true })
	if code, _, _ := call("POST", "/play", play(song), true); code != 423 {
		t.Errorf("locked: %d", code)
	}
	a.wait(func() { a.locked = false })
	if code, out, _ := call("POST", "/stop", "", true); code != 200 || out["status"] != "stopped" {
		t.Errorf("stop: %d %v", code, out)
	}
	if code, _, _ := call("GET", "/play", "", true); code != 405 {
		t.Errorf("GET /play: %d", code)
	}
	var rows int
	a.wait(func() { rows = len(a.cfg.Queue) })
	if rows != 0 {
		t.Errorf("a refused request added %d rows", rows)
	}
}

// Over HTTP, a real file: added and hosting started (202), then playing
func TestControlServerPlays(t *testing.T) {
	if findTool("mediamtx") == "" || findTool("ffmpeg") == "" {
		t.Skip("needs mediamtx and ffmpeg")
	}
	tempHome(t)
	clip := filepath.Join(t.TempDir(), "tavern.mkv")
	if out, err := exec.Command(findTool("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x240:r=30:d=4",
		"-f", "lavfi", "-i", "sine=f=440:d=4", "-c:v", "libx264", "-c:a", "libopus", clip).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	a := testApp(t)
	srv := httptest.NewServer(a.controlHandler())
	defer srv.Close()
	req, _ := http.NewRequest("POST", srv.URL+"/play", strings.NewReader(fmt.Sprintf(`{"path":%q,"loop":true}`, clip)))
	req.Header.Set(controlHeader, "1")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 202 {
		t.Fatalf("not hosting yet: %d", res.StatusCode)
	}
	for end := time.Now().Add(30 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		var s string
		a.wait(func() { s = a.state() })
		if s == "movie" {
			break
		}
		if time.Now().After(end) {
			t.Fatalf("never played: %s", s)
		}
	}
	a.wait(func() { a.controlStop() })
}

// Settings > Network turns the control server on and off; a port another program has is
// refused, saying so, and the setting stays off
func TestControlSetting(t *testing.T) {
	tempHome(t)
	a := testApp(t)
	port := freePort()
	a.wait(func() { a.cfg.ControlPort = Number(port) })
	stop := func() (int, error) {
		req, _ := http.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:%d/stop", port), nil)
		req.Header.Set(controlHeader, "1")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return 0, err
		}
		res.Body.Close()
		return res.StatusCode, nil
	}
	if _, err := stop(); err == nil {
		t.Fatal("listening while off")
	}
	p := a.Prefs()
	p.Control = true
	if why := a.SetPrefs(p); why != "" {
		t.Fatal(why)
	}
	if code, err := stop(); err != nil || code != 200 {
		t.Fatalf("on, yet %d %v", code, err)
	}
	if !a.Prefs().Control {
		t.Error("Prefs doesn't say it's on")
	}
	if why := a.SetPrefs(p); why != "" { // checked again while on: the server stays up
		t.Fatal(why)
	}
	if code, err := stop(); err != nil || code != 200 {
		t.Fatalf("on twice, yet %d %v", code, err)
	}
	p.Control = false
	if why := a.SetPrefs(p); why != "" {
		t.Fatal(why)
	}
	if _, err := stop(); err == nil {
		t.Error("still listening once off")
	}

	other, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	p.Control = true
	if why := a.SetPrefs(p); !strings.Contains(why, fmt.Sprintf("127.0.0.1:%d", port)) {
		t.Errorf("a taken port: %q", why)
	}
	if a.Prefs().Control {
		t.Error("the setting is on though nothing listens")
	}
}

// Edit as Text starts, stops and moves the control server as Settings does
func TestControlSettingsText(t *testing.T) {
	tempHome(t)
	a := testApp(t)
	port := freePort()
	with := func(on bool) {
		t.Helper()
		var cfg map[string]any
		if err := json.Unmarshal([]byte(a.SettingsText()), &cfg); err != nil {
			t.Fatal(err)
		}
		cfg["control"], cfg["control_port"] = on, port
		text, _ := json.Marshal(cfg)
		if why := a.SetSettingsText(string(text)); why != "" {
			t.Fatal(why)
		}
	}
	stop := func() (int, error) {
		req, _ := http.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:%d/stop", port), nil)
		req.Header.Set(controlHeader, "1")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return 0, err
		}
		res.Body.Close()
		return res.StatusCode, nil
	}
	with(false)
	if _, err := stop(); err == nil {
		t.Fatal("listening while off")
	}
	with(true)
	if code, err := stop(); err != nil || code != 200 {
		t.Fatalf("on by text, yet %d %v", code, err)
	}
	oldPort := port
	port = freePort() // moved by text while still on
	with(true)
	if code, err := stop(); err != nil || code != 200 {
		t.Fatalf("moved by text, the new port gives %d %v", code, err)
	}
	req, _ := http.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:%d/stop", oldPort), nil)
	req.Header.Set(controlHeader, "1")
	if res, err := http.DefaultClient.Do(req); err == nil {
		res.Body.Close()
		t.Errorf("the old port still answers %d after the move", res.StatusCode)
	}
	with(false)
	if _, err := stop(); err == nil {
		t.Error("still listening once off by text")
	}
}

// A control play that was in flight as the app quit doesn't start hosting
func TestControlPlayRefusedWhileQuitting(t *testing.T) {
	tempHome(t)
	a := testApp(t)
	song := filepath.Join(t.TempDir(), "song.mka")
	if err := os.WriteFile(song, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	a.closing.Store(true)
	defer a.closing.Store(false) // testApp's cleanup shuts down
	var res controlResult
	rows, starting := -1, true
	a.wait(func() {
		res = a.controlPlayItem(&Item{Path: song, Kind: "audio"}, true)
		rows, starting = len(a.cfg.Queue), a.hostStarting
	})
	if res.Status != 503 || rows != 0 || starting {
		t.Errorf("quitting: %+v, %d rows, starting %v", res, rows, starting)
	}
}

// The control port can't be the guests' page's or its media's
func TestControlPortRefusesTheSites(t *testing.T) {
	tempHome(t)
	a := testApp(t)
	for _, port := range []int{httpPort, icePort} {
		a.wait(func() {
			a.cfg.Control, a.cfg.ControlPort = true, Number(port)
			why := a.startControl()
			if !strings.Contains(why, fmt.Sprint(httpPort)) || !strings.Contains(why, fmt.Sprint(icePort)) || a.control != nil {
				t.Errorf("port %d: %q", port, why)
			}
		})
	}
}
