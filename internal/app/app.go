// Package app is FileHop's server. It is deliberately small: the converter is
// the browser app in web/ and runs entirely in the tab, so the server only
// hands out those files with the right headers, signs people in with HOP ID,
// and answers the family's signed /hop/* protocol.
package app

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/navi-crwn/FileHop/internal/db"
	"github.com/navi-crwn/FileHop/internal/hop"
)

type Config struct {
	Version          string
	BaseURL          string   // https://file.hel.ink, no trailing slash
	SSOURL           string   // https://hub.hel.ink; empty turns sign-in and /hop/* off
	SSOSecret        string   // this app's secret in the hub registry (HOP_SSO_SECRET_FILEHOP there)
	SSOClient        string   // the slug the hub knows this app by
	HopClients       []string // apps that may call /hop/* (imperium, helink)
	SecureCookies    bool
	TrustProxy       bool     // read the visitor address from X-Forwarded-For (behind nginx)
	StunURLs         []string // ICE: STUN servers for /send, from the environment
	PixelHopURL      string   // https://pixel.<family domain>; with the secret below turns "Save to PixelHop" on
	PixelHopLinkURL  string   // optional: the https host PixelHop builds its links on, when it is outside the family domain
	PixelHopSecret   string   // FileHop's own secret for PixelHop's store (32+ characters, never the SSO secret)
	PixelHopMaxBytes int64    // largest file forwarded; 0 means PixelHop's 20 MB default
}

func (c Config) SSOEnabled() bool { return c.SSOURL != "" && len(c.SSOSecret) >= 32 }

type App struct {
	cfg     Config
	db      *db.DB
	static  fs.FS
	index   []byte
	pages   map[string]map[string][]byte // the shell as each public route is served, per language (pages.go)
	used    usedTickets
	nonces  hop.Nonces
	started time.Time
	hubUp   func() bool // is the hub reachable (cached); replaced in tests
	ann     *annSource  // family announcements from the hub (announce.go)
	origin  string      // the public address of this installation (origin.go), "" without one
	send    sendHub
	px      pixelGate
	// the hub's app registry for the family list (family.go); famClient is replaced in tests
	famReg    famRegCache
	famClient *http.Client
}

// New builds the handler. static is the built browser app (web/dist).
func New(cfg Config, d *db.DB, static fs.FS) (*App, error) {
	index, err := fs.ReadFile(static, "index.html")
	if err != nil {
		return nil, err
	}
	origin := publicOrigin(cfg.BaseURL)
	pages := buildPages(index, origin, cfg.feedbackBase(), cfg.Version)
	a := &App{cfg: cfg, db: d, static: static, index: siteIndex(index, origin), origin: origin, pages: pages, used: usedTickets{m: map[string]int64{}}, started: time.Now()}
	a.hubUp = newHubProbe(cfg.SSOURL).Up
	if cfg.SSOEnabled() {
		a.ann = newAnnSource(cfg.SSOURL)
	}
	return a, nil
}

func (a *App) Handler() http.Handler {
	m := http.NewServeMux()

	// Plain liveness for nginx and the hub watchdog (registry default /healthz).
	m.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := a.db.Ping(); err != nil {
			http.Error(w, "db", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Write([]byte("ok\n"))
	})

	a.hopRoutes(m)

	m.HandleFunc("GET /changelog", a.changelog)
	m.HandleFunc("GET /changelog/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/changelog/" {
			a.serveStatic(w, r) // /changelog/x is no page: the shell, 404
			return
		}
		u := "/changelog"
		if r.URL.RawQuery != "" {
			u += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, u, http.StatusMovedPermanently)
	})
	m.HandleFunc("GET /sitemap.xml", a.sitemap)
	m.HandleFunc("GET /dashboard", a.dashboard)
	m.HandleFunc("GET /dashboard/", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/dashboard", http.StatusMovedPermanently)
	})

	m.HandleFunc("GET /auth/sso", a.ssoStart)
	m.HandleFunc("GET /auth/sso/callback", a.ssoCallback)
	m.HandleFunc("GET /auth/sso/logout", a.ssoLogout)
	m.HandleFunc("GET /api/v1/me", a.apiMe)
	m.HandleFunc("POST /api/v1/logout", a.apiLogout)
	m.HandleFunc("POST /api/v1/pixelhop/save", a.pixelSave)
	m.HandleFunc("POST /api/send/room", a.sendNewRoom)
	m.HandleFunc("GET /api/send/config", a.sendConfig)
	m.HandleFunc("GET /api/send/signal", a.sendSignal)
	m.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not_found"})
	})

	// Everything else is the browser app: the pages in publicPages (/ and /send) get the shell, any other
	// path without a file is a 404 (serveStatic). A new browser route must be added to publicPages.
	m.HandleFunc("/", a.serveStatic)
	return secure(m)
}

// ---------- the browser app ----------

/*
The CSP is the one in WIRING.md. 'wasm-unsafe-eval' is needed by hash-wasm

	and pdf.js; nothing else may evaluate code. connect-src stays 'self': the
	session check is same-origin and sign-in is a navigation, not a fetch.
*/
const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; " +
	"style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; " +
	"connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

// setAppHeaders is the cross-origin isolation and CSP of the app's own pages
// (the shell, its files and /changelog); never of the hub or marketing pages.
func setAppHeaders(h http.Header) {
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cross-Origin-Embedder-Policy", "require-corp")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Content-Security-Policy", csp)
}

func (a *App) serveStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	h := w.Header()
	setAppHeaders(h)

	if name == "" || name == "index.html" || !strings.Contains(path.Base(name), ".") {
		// The shell, for / and for app routes such as /send.
		if st, err := fs.Stat(a.static, name); name != "" && name != "index.html" && err == nil && !st.IsDir() {
			// a real file without an extension: fall through to it
		} else {
			h.Set("Content-Type", "text/html; charset=utf-8")
			h.Set("Cache-Control", "private, no-cache") // in the visitor's language: never from a shared cache
			body, known := a.shell(name, r, h)
			if !known {
				// Not a page of the app: a real 404, still wearing the shell so the app can show
				// its own not-found screen (never a 200 for an address that is no page: soft 404).
				w.WriteHeader(http.StatusNotFound)
			}
			if r.Method != http.MethodHead {
				w.Write(body)
			}
			return
		}
	}
	f, err := a.static.Open(name)
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.IsDir() {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	if strings.HasPrefix(name, "assets/") || strings.HasPrefix(name, "hop-fonts/") || strings.HasPrefix(name, "hop-ui/") || strings.HasPrefix(name, "vendor/") {
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "no-cache")
	}
	if strings.HasSuffix(name, ".mjs") {
		h.Set("Content-Type", "text/javascript; charset=utf-8")
	} else if strings.HasSuffix(name, ".webmanifest") {
		h.Set("Content-Type", "application/manifest+json")
	}
	if name == "robots.txt" {
		if b, err := fs.ReadFile(a.static, name); err == nil {
			http.ServeContent(w, r, name, st.ModTime(), bytes.NewReader(siteRobots(b, a.origin)))
			return
		}
	}
	http.ServeContent(w, r, name, st.ModTime(), f.(readSeeker))
}

type readSeeker interface {
	Read([]byte) (int, error)
	Seek(int64, int) (int64, error)
}

// secure adds the headers every answer gets, whatever produced it.
func secure(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Permissions-Policy", "geolocation=(), microphone=(), camera=()")
		h.Set("X-Frame-Options", "DENY")
		if privatePath(r.URL.Path) {
			h.Set("X-Robots-Tag", "noindex")
		}
		next.ServeHTTP(w, r)
	})
}

// ---------- small helpers ----------

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("json: %v", err)
	}
}

func randToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashHex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}
