package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
)

// The queue and settings live in the party file (store.go), as one JSON
// setting, "config"; nothing about a session does, except what an app on
// viewers' pages keeps. None of the settings are in the window.
type Config struct {
	OpenRouterPorts bool    `json:"open_router_ports"` // ask the router (NAT-PMP/UPnP) to let friends in; false = this network only
	Bitrate         string  `json:"bitrate"`
	Preset          string  `json:"preset"`
	Skip            Number  `json:"skip"`                   // minutes into the first movie played
	Countdown       Number  `json:"countdown"`              // seconds of "up next" card before each movie; 0 for none
	CacheGB         Number  `json:"cache_gb"`               // downloads kept, in GB: past it the oldest go (download.go); 0 for no limit
	CheckUpdates    bool    `json:"check_updates"`          // look for a newer Mouse Party once a day (updates.go)
	InstallUpdates  bool    `json:"install_updates"`        // and download it, to go in when the app quits
	Notify          bool    `json:"notify"`                 // a notification when a friend arrives or a download finishes, while the app is behind others (mac.go)
	Welcomed        bool    `json:"welcomed"`               // the welcome has been shown (Help > Welcome to Mouse Party shows it again)
	MaxViewers      Number  `json:"max_viewers"`            // how many can watch at once; one more is told the party is full (chat.go); 0 for no limit
	NoSandbox       bool    `json:"no_sandbox,omitempty"`   // the site, MediaMTX, cloudflared and ffmpeg run without their sandboxes (sandbox.go): only if one is wrong on this macOS
	Control         bool    `json:"control,omitempty"`      // another program on this Mac may play a file and stop (control.go): Settings > Network
	ControlPort     Number  `json:"control_port,omitempty"` // the control server's port on 127.0.0.1; 0 for controlPortDefault
	Queue           []*Item `json:"queue"`
	Position        int     `json:"position"` // queue row now playing, or next to play
}

// Item is one row: a movie, a song, a PDF, a database or another document, from
// a file or from a download link.
type Item struct {
	Path      string        `json:"path"`
	Kind      string        `json:"kind,omitempty"` // video, audio (played over a still of its cover), pdf or text (a document pandoc reads: read together) or db (SQLite, looked through together)
	Duration  float64       `json:"duration,omitempty"`
	Note      string        `json:"note,omitempty"`
	Pages     int           `json:"pages,omitempty"`
	Page      int           `json:"page,omitempty"`
	Size      int64         `json:"size,omitempty"`      // a database's bytes
	At        string        `json:"at,omitempty"`        // the database's page viewers were last on (a path in Datasette)
	Paused    float64       `json:"paused,omitempty"`    // seconds into a video where it was stopped (Stop, a quit, another row): it plays on from there
	Subtitles *[]Track      `json:"subtitles,omitempty"` // what was found; nil until looked for
	Subs      *SubsSettings `json:"subs,omitempty"`      // what to do with them
	Audio     *[]AudioTrack `json:"audio,omitempty"`     // its sound tracks; nil until looked at
	Sound     float64       `json:"sound,omitempty"`     // seconds its sound is moved against its picture, for a file whose two don't line up (positive: later); Settings > Streaming
	URL       string        `json:"url,omitempty"`       // a download link (download.go): Path is its download, in the cache
	Got       bool          `json:"got,omitempty"`       // the download is complete; until then the row is off, counting bytes
	Cleared   bool          `json:"cleared,omitempty"`   // an earlier Mouse Party's row kept, greyed, when its download was cleared: taken out at start (syncDownloads)
	Missing   bool          `json:"-"`                   // its file isn't there now (App.watchFiles)
	dl        *download     // the download under way (download.go); nil otherwise
	stopped   chan struct{}
}

// isDoc: a PDF, a database or another document, which viewers' pages show themselves (the stream carries a card)
func (it *Item) isDoc() bool { return it.kind() == "pdf" || it.kind() == "db" || it.kind() == "text" }

// paged: a PDF, or another document laid out (by viewers' pages: session.go SetPages), has pages to slide through
func (it *Item) paged() bool { return (it.kind() == "pdf" || it.kind() == "text") && it.Pages > 0 }

func (it *Item) kind() string {
	if it.Kind == "" {
		return "video"
	}
	return it.Kind
}

// SubsSettings: Mode is "viewers" (each viewer turns them on), "burn" (one track,
// Burn, drawn into the video for everyone) or "off". Offset shifts them, in
// seconds (positive = later). Files are subtitle files dropped onto the movie.
type SubsSettings struct {
	Mode   string   `json:"mode"`
	Burn   string   `json:"burn,omitempty"`
	Offset float64  `json:"offset"`
	Files  []string `json:"files"`
}

// Number reads a setting written either as a number or as a string ("10"), as
// the Python app wrote them.
type Number float64

func (n *Number) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		f, err := strconv.ParseFloat(s, 64)
		if err != nil {
			f = 0
		}
		*n = Number(f)
		return nil
	}
	var f float64
	if err := json.Unmarshal(b, &f); err != nil {
		return err
	}
	*n = Number(f)
	return nil
}

func cacheDir() string {
	d, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(d, "Mouse Party")
}

// loadConfig: the settings kept in the party, or the defaults (p nil: nothing kept)
func loadConfig(p *party) *Config {
	cfg := &Config{OpenRouterPorts: true, Bitrate: "2500k", Preset: "veryfast", Countdown: 10, CacheGB: 20, MaxViewers: 10, CheckUpdates: true, InstallUpdates: true, Notify: true, Queue: []*Item{}}
	if p != nil {
		if b, ok := p.setting("config"); ok {
			json.Unmarshal(b, cfg)
		}
	}
	if cfg.Queue == nil {
		cfg.Queue = []*Item{}
	}
	cfg.Position = max(0, min(cfg.Position, len(cfg.Queue)))
	cfg.Bitrate = fmt.Sprintf("%dk", nearestBitrate(kbps(cfg.Bitrate))) // one of the Settings window's choices
	return cfg
}

func saveConfig(p *party, cfg *Config) {
	if p == nil {
		return
	}
	if b, err := json.Marshal(cfg); err == nil {
		p.setSetting("config", b)
	}
}
