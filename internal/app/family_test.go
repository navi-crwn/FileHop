package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/navi-crwn/FileHop/internal/db"
	"github.com/navi-crwn/FileHop/web"
)

// builtHubApp serves the real web/dist with a hub configured, whose registry is the given list.
func builtHubApp(t *testing.T, sso bool, reg []hubApp) (*App, *httptest.Server) {
	t.Helper()
	d, err := db.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	cfg := Config{Version: "test", SSOClient: "filehop"}
	if sso {
		cfg.SSOURL, cfg.SSOSecret = "https://id.family.example", testSecret
	}
	a, err := New(cfg, d, web.Dist())
	if err != nil {
		t.Fatal(err)
	}
	a.hubUp = func() bool { return true }
	a.ann = nil
	if sso {
		a.setHubApps(reg)
	}
	srv := httptest.NewServer(a.Handler())
	t.Cleanup(srv.Close)
	return a, srv
}

// links people click (the canonical and hreflang addresses are the site's own, set in index.html)
var prodLink = regexp.MustCompile(`<a [^>]*href="https?://([a-z]+\.)?hel\.ink[^"]*"`)

// A self-hosted family links to itself: the family list, Help, Terms, Announcements and "Part of" follow the
// hub this FileHop is connected to and the addresses its registry gives, never the public hel.ink apps. Apps
// the hub hides or has paused are left out.
func TestFamilyLinksFollowTheHub(t *testing.T) {
	_, srv := builtHubApp(t, true, []hubApp{
		{Slug: "pixelhop", URL: "https://pics.family.example/", Status: "active"},
		{Slug: "notehop", URL: "https://notes.family.example", Status: "paused"},
		{Slug: "linkhop", URL: "https://links.family.example", Status: "active", Hidden: true},
		{Slug: "payhop", URL: "javascript:alert(1)", Status: "active"},
		{Slug: "filehop", URL: "https://files.family.example", Status: "active"},
	})
	for _, path := range []string{"/", "/send", "/changelog"} {
		_, body := fetchPage(t, srv.URL+path)
		if m := prodLink.FindAllString(body, -1); len(m) > 0 {
			t.Errorf("%s still links to production: %v", path, m)
		}
		for _, want := range []string{`href="https://pics.family.example"`, `href="https://id.family.example"`} {
			if !strings.Contains(body, want) {
				t.Errorf("%s: missing %s", path, want)
			}
		}
		for _, gone := range []string{"notes.family.example", "links.family.example", "javascript:", "files.family.example"} {
			if strings.Contains(body, gone) {
				t.Errorf("%s: lists %s, which the hub does not offer here", path, gone)
			}
		}
	}
	_, body := fetchPage(t, srv.URL+"/send")
	for _, want := range []string{`href="https://id.family.example/help"`, `href="https://id.family.example/terms"`, `href="https://id.family.example/announcements"`} {
		if !strings.Contains(body, want) {
			t.Errorf("/send: missing %s", want)
		}
	}

	// the browser app reads the same list from /api/v1/me
	res, err := http.Get(srv.URL + "/api/v1/me")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var me struct {
		Family []struct{ Slug, URL string } `json:"family"`
	}
	if err := json.NewDecoder(res.Body).Decode(&me); err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, f := range me.Family {
		got = append(got, f.Slug+"="+f.URL)
	}
	if strings.Join(got, " ") != "hub=https://id.family.example pixelhop=https://pics.family.example" {
		t.Errorf("/api/v1/me family = %v", got)
	}
}

// "Part of HEL.ink" names the site by its name and links to the hub this FileHop is connected to.
func TestPartOfNamesHELinkAndLinksToTheHub(t *testing.T) {
	_, srv := builtHubApp(t, true, nil)
	for _, path := range []string{"/", "/send", "/changelog", "/changelog?lang=de"} {
		_, body := fetchPage(t, srv.URL+path)
		// old release notes may still quote the former name; the page's own words may not
		for _, m := range regexp.MustCompile(`(?s)<a class="ft-part".*?</a>`).FindAllString(body, -1) {
			if strings.Contains(m, "Hop Easy Link") {
				t.Errorf("%s: \"Part of\" still says Hop Easy Link", path)
			}
		}
		if !regexp.MustCompile(`<a class="ft-part" href="https://id\.family\.example" rel="noopener">.*?<b>HEL\.ink</b>`).MatchString(body) {
			t.Errorf("%s: no \"Part of HEL.ink\" linking to the hub", path)
		}
	}
}

// Without a hub there is no family: no family list, no Help/Terms/Announcements on hel.ink, no "Part of".
func TestNoHubNoFamilyLinks(t *testing.T) {
	_, srv := builtHubApp(t, false, nil)
	for _, path := range []string{"/", "/send", "/changelog"} {
		_, body := fetchPage(t, srv.URL+path)
		if m := prodLink.FindAllString(body, -1); len(m) > 0 {
			t.Errorf("%s links to production without a hub: %v", path, m)
		}
		if strings.Contains(body, "/hop-marks/") || strings.Contains(body, `class="ft-part"`) {
			t.Errorf("%s shows the family list without a hub", path)
		}
	}
}

// The registry is read with a request signed as this app, and only http(s) answers are kept.
func TestFamilyRegistryIsSignedAsFileHop(t *testing.T) {
	var gotApp, gotPath string
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotApp, gotPath = r.Header.Get("X-HOP-App"), r.URL.Path
		if r.Header.Get("X-HOP-Signature") == "" {
			http.Error(w, "unsigned", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"data":[{"slug":"linkhop","url":"https://l.example","status":"active","hidden":false}]}`))
	}))
	defer hub.Close()
	apps, err := fetchHubApps(context.Background(), regTrip{client: hub.Client(), base: hub.URL, app: "filehop", secret: testSecret})
	if err != nil {
		t.Fatal(err)
	}
	if gotApp != "filehop" || gotPath != "/api/hop/apps" {
		t.Errorf("signed as %q for %q", gotApp, gotPath)
	}
	if len(apps) != 1 || apps[0].Slug != "linkhop" || apps[0].URL != "https://l.example" {
		t.Errorf("apps = %+v", apps)
	}
}

// Signing out goes on to the hub, an app of the family or FileHop itself, and to nobody else: a neighbour under
// the same ending (co.uk) or on the same host with another port is a stranger.
func TestSignOutFollowsOnlyTheFamily(t *testing.T) {
	a, srv := builtHubApp(t, true, []hubApp{
		{Slug: "notehop", URL: "https://notes.example.co.uk", Status: "active"},
		{Slug: "payhop", URL: "https://pay.elsewhere.org/", Status: "paused", Hidden: true},
	})
	a.cfg.SSOURL, a.cfg.BaseURL = "https://hub.example.co.uk", "https://files.example.co.uk"
	c := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	goes := func(next string) string {
		return mustGet(t, c, srv.URL+"/auth/sso/logout?next="+url.QueryEscape(next)).Header.Get("Location")
	}
	for _, next := range []string{
		"https://hub.example.co.uk/logout/done",
		"https://HUB.example.co.uk:443/",
		"https://example.co.uk/", // the hub's public home, one step above it
		"https://notes.example.co.uk/auth/sso/logout?next=https%3A%2F%2Fexample.co.uk%2F",
		"https://pay.elsewhere.org/auth/sso/logout", // also an app that is hidden or paused has a session to end
		"https://files.example.co.uk/",
	} {
		if got := goes(next); got != next {
			t.Errorf("next=%s went to %s", next, got)
		}
	}
	for _, next := range []string{
		"https://evil.co.uk/x", "https://co.uk/", "https://other.example.co.uk/", "https://a.notes.example.co.uk/", "https://hub.example.co.uk.evil.org/",
		"http://hub.example.co.uk/", "https://hub.example.co.uk:8443/", "https://me@hub.example.co.uk/", "https://hub.example.co.uk@evil.co.uk/",
		`https://evil.co.uk\@hub.example.co.uk/`, "//hub.example.co.uk/", "https:hub.example.co.uk", "javascript:alert(1)", "/send", "",
	} {
		if got := goes(next); got != "/" {
			t.Errorf("next=%s went to %s", next, got)
		}
	}
	// a hub on this computer: the port tells the apps apart
	a.cfg.SSOURL = "http://localhost:8000"
	a.setHubApps([]hubApp{{Slug: "notehop", URL: "http://localhost:8097"}})
	if got := goes("http://localhost:8097/auth/sso/logout"); got != "http://localhost:8097/auth/sso/logout" {
		t.Errorf("app next to the hub: %s", got)
	}
	if got := goes("http://localhost:9999/"); got != "/" {
		t.Errorf("another program on this computer: %s", got)
	}
	a.cfg.SSOURL = "http://192.0.2.5:8000" // nothing is above a number
	if got := goes("http://0.2.5:8000/"); got != "/" {
		t.Errorf("part of the hub's number: %s", got)
	}
}

// Right after a start the list may not be here yet. The next app's sign-out must not be skipped for that.
func TestSignOutReadsTheFamilyWhenItIsNotKnownYet(t *testing.T) {
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":[{"slug":"notehop","url":"https://notes.example.org","status":"active"}]}`))
	}))
	defer hub.Close()
	a, srv := builtHubApp(t, true, nil)
	a.cfg.SSOURL = hub.URL
	a.famReg.apps, a.famReg.freshUntil = nil, time.Time{}
	c := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	next := "https://notes.example.org/auth/sso/logout"
	if got := mustGet(t, c, srv.URL+"/auth/sso/logout?next="+url.QueryEscape(next)).Header.Get("Location"); got != next {
		t.Errorf("went to %s", got)
	}
}
