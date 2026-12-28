package app

import (
	"context"
	"encoding/json"
	"html/template"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/navi-crwn/FileHop/internal/hop"
)

// The HOP family list (footer, dashboard sidebar, changelog footer) shows the apps this installation's hub
// really has, at the addresses the hub gives for them, so a self-hosted family links to itself and never to
// the public hel.ink apps. The list is the hub's registry (GET {hub}/api/hop/apps, signed as this app), read
// by the server in the background and kept five minutes; a hub that is slow or down never holds up a page.
// Without a hub there is no family to show, so the list is left out. The browser never asks the hub itself
// (CSP connect-src 'self'): /api/v1/me hands it the list.

const (
	famRegTTL     = 5 * time.Minute
	famRegRetry   = time.Minute
	famRegTimeout = 2 * time.Second
	famRegMaxBody = 256 << 10
)

// familyCatalog is the family in its fixed order, with the names and marks this app ships (the hop-assets
// manifest, tools/hop-apps.json, minus FileHop). Addresses are never written here: they come from the hub.
var familyCatalog = []familyApp{
	{Slug: "hub", Name: "HOP ID", Mark: "/hop-id-mark.png"},
	{Slug: "linkhop", Name: "LinkHop", Mark: "/hop-marks/linkhop.svg"},
	{Slug: "biohop", Name: "BioHop", Mark: "/hop-marks/biohop.svg"},
	{Slug: "pixelhop", Name: "PixelHop", Mark: "/hop-marks/pixelhop.svg"},
	{Slug: "notehop", Name: "NoteHop", Mark: "/hop-marks/notehop.svg"},
	{Slug: "payhop", Name: "PayHop", Mark: "/hop-marks/payhop.svg"},
}

// hubApp is one row of the hub's app registry.
type hubApp struct {
	Slug   string `json:"slug"`
	URL    string `json:"url"`
	Status string `json:"status"`
	Hidden bool   `json:"hidden"`
}

type famRegCache struct {
	mu         sync.Mutex
	apps       []hubApp // the last good answer
	freshUntil time.Time
	retryAfter time.Time
	busy       bool
}

// regTrip is what the background refresh needs, copied on the caller's goroutine so the refresh never reads
// App fields that a test may change while it runs.
type regTrip struct {
	client            *http.Client
	base, app, secret string
}

func (a *App) regTrip() regTrip {
	client := a.famClient
	if client == nil {
		client = &http.Client{Timeout: famRegTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	return regTrip{client: client, base: strings.TrimRight(a.cfg.SSOURL, "/"), app: a.cfg.SSOClient, secret: a.cfg.SSOSecret}
}

// hubApps is the hub's registry as last read; an expired copy starts one refresh in the background.
func (a *App) hubApps() []hubApp {
	if !a.cfg.SSOEnabled() {
		return nil
	}
	c := &a.famReg
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if now.After(c.freshUntil) && now.After(c.retryAfter) && !c.busy {
		c.busy = true
		go a.refreshHubApps(a.regTrip())
	}
	return c.apps
}

// hubAppsNow is hubApps for a question that cannot wait for the next page: when nothing was read yet, it asks
// the hub now, at most once per famRegRetry.
func (a *App) hubAppsNow() []hubApp {
	c := &a.famReg
	c.mu.Lock()
	now := time.Now()
	ask := now.After(c.freshUntil) && now.After(c.retryAfter) && c.apps == nil && !c.busy
	c.busy = c.busy || ask
	c.mu.Unlock()
	if ask {
		a.refreshHubApps(a.regTrip())
	}
	return a.hubApps()
}

// setHubApps stores a registry answer (the refresh, and tests).
func (a *App) setHubApps(apps []hubApp) {
	c := &a.famReg
	c.mu.Lock()
	defer c.mu.Unlock()
	c.apps, c.freshUntil = apps, time.Now().Add(famRegTTL)
}

func (a *App) refreshHubApps(t regTrip) {
	apps, err := fetchHubApps(context.Background(), t)
	if err == nil {
		a.setHubApps(apps)
	}
	c := &a.famReg
	c.mu.Lock()
	defer c.mu.Unlock()
	c.busy = false
	if err != nil {
		c.retryAfter = time.Now().Add(famRegRetry)
	}
}

func fetchHubApps(ctx context.Context, t regTrip) ([]hubApp, error) {
	ctx, cancel := context.WithTimeout(ctx, famRegTimeout)
	defer cancel()
	const path = "/api/hop/apps"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, t.base+path, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range hop.Headers(t.app, t.secret, "system", http.MethodGet, path, nil) {
		req.Header[k] = v
	}
	req.Header.Set("Accept", "application/json")
	resp, err := t.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, http.ErrNotSupported
	}
	var doc struct {
		Data []hubApp `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, famRegMaxBody)).Decode(&doc); err != nil {
		return nil, err
	}
	return doc.Data, nil
}

// familyApps is the HOP family as this installation has it: HOP ID (the hub) first, then every other app the
// hub lists as active and not hidden, in family order, at the hub's address for it. FileHop itself is never
// listed. Without a hub: nothing.
func (a *App) familyApps() []familyApp {
	if !a.cfg.SSOEnabled() {
		return nil
	}
	urls := map[string]string{"hub": strings.TrimRight(a.cfg.SSOURL, "/")}
	for _, r := range a.hubApps() {
		if r.Hidden || (r.Status != "" && r.Status != "active") || r.Slug == "hub" {
			continue
		}
		if u := strings.TrimRight(r.URL, "/"); strings.HasPrefix(u, "https://") || strings.HasPrefix(u, "http://") {
			urls[r.Slug] = u
		}
	}
	var out []familyApp
	for _, f := range familyCatalog {
		if u, ok := urls[f.Slug]; ok {
			f.URL = u
			out = append(out, f)
		}
	}
	return out
}

// familySlot is the mark the pre-rendered first views carry where the family list goes; the list itself is
// filled in per request (familyHTML), because the hub's registry is read after the pages are built.
func familySlot(size int) string { return "<!--hop-family:" + strconv.Itoa(size) + "-->" }

// familyHTML is the family list as links, the way the first views and App.svelte draw it.
func familyHTML(apps []familyApp, size int) string {
	var b strings.Builder
	s := strconv.Itoa(size)
	for _, f := range apps {
		b.WriteString(`<a href="` + template.HTMLEscapeString(f.URL) + `" rel="noopener"><img src="` + template.HTMLEscapeString(f.Mark) +
			`" alt="" width="` + s + `" height="` + s + `">` + template.HTMLEscapeString(f.Name) + `</a>`)
	}
	return b.String()
}

// fillFamily puts the current family list into a pre-rendered page.
func (a *App) fillFamily(page []byte) []byte {
	if !strings.Contains(string(page), "<!--hop-family:") {
		return page
	}
	apps := a.familyApps()
	s := string(page)
	for _, size := range []int{16, 18} {
		s = strings.ReplaceAll(s, familySlot(size), familyHTML(apps, size))
	}
	return []byte(s)
}

// WarmFamily starts the first read of the hub's registry at start-up, so the first visitor already gets the
// whole family list (main calls it; tests do not, so they never ask a real hub).
func (a *App) WarmFamily() { _ = a.hubApps() }
