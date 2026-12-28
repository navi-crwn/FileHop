package app

import (
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/navi-crwn/FileHop/internal/db"
	"github.com/navi-crwn/FileHop/web"
)

// builtSite is builtApp with other settings.
func builtSite(t *testing.T, cfg Config) *httptest.Server {
	t.Helper()
	d, err := db.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	a, err := New(cfg, d, web.Dist())
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(a.Handler())
	t.Cleanup(srv.Close)
	return srv
}

var anyAddress = regexp.MustCompile(`https?://[^/"<\s]+`)

// siteAddresses are the addresses a page, robots.txt or sitemap.xml gives, without the ones that are not about
// this site: the vocabularies, the maker's own address in the data block, and the changelog's links to GitHub.
func siteAddresses(body string) map[string]bool {
	out := map[string]bool{}
	for _, a := range anyAddress.FindAllString(strings.ReplaceAll(body, `"url":"https://hel.ink"`, ""), -1) {
		switch a {
		case "https://schema.org", "http://www.sitemaps.org", "http://www.w3.org", "https://json.schemastore.org", "https://github.com":
		default:
			out[a] = true
		}
	}
	return out
}

// Everything a search engine or a link preview reads must give the address of this installation
// (FILEHOP_BASE_URL), not the one of the public site that is written in index.html.
func TestPagesGiveTheAddressOfThisInstallation(t *testing.T) {
	const own = "https://files.example.org"
	srv := builtSite(t, Config{Version: "test", BaseURL: own})
	for _, path := range []string{"/", "/send", "/send?lang=de", "/changelog", "/changelog?lang=id", "/no-such-page", "/sitemap.xml", "/robots.txt", "/manifest.webmanifest"} {
		_, body := fetchPage(t, srv.URL+path)
		got := siteAddresses(body)
		if delete(got, own); len(got) > 0 {
			t.Errorf("%s names %v", path, got)
		}
	}
	for _, path := range []string{"/", "/changelog"} {
		_, page := fetchPage(t, srv.URL+path+"?lang=de")
		for _, want := range []string{
			`<link rel="canonical" href="` + own + path + `?lang=de">`, `<meta property="og:url" content="` + own + path + `?lang=de">`,
			`<meta property="og:image" content="` + own + `/og-image.png">`, `hreflang="x-default" href="` + own + path + `">`,
		} {
			if !strings.Contains(page, want) {
				t.Errorf("%s: no %s", path, want)
			}
		}
	}
	if _, home := fetchPage(t, srv.URL+"/"); !strings.Contains(home, `"url":"`+own+`/"`) {
		t.Error("the app data has another address")
	}
	if _, robots := fetchPage(t, srv.URL+"/robots.txt"); !strings.Contains(robots, "\nSitemap: "+own+"/sitemap.xml\n") || !strings.Contains(robots, "Disallow: /dashboard") {
		t.Errorf("robots.txt: %s", robots)
	}
	if _, sm := fetchPage(t, srv.URL+"/sitemap.xml"); !strings.Contains(sm, "<loc>"+own+"/send</loc>") {
		t.Errorf("sitemap.xml: %s", sm)
	}
}

// Without a public address there is nothing true to say, so the tags are left out. The pages themselves stay whole.
func TestNoAddressIsGivenWithoutAPublicOne(t *testing.T) {
	for _, base := range []string{"", "http://localhost:8095", "http://192.168.1.20:8095"} {
		srv := builtSite(t, Config{Version: "test", BaseURL: base})
		for _, path := range []string{"/", "/send?lang=de", "/changelog", "/robots.txt"} {
			_, body := fetchPage(t, srv.URL+path)
			if got := siteAddresses(body); len(got) > 0 {
				t.Errorf("%q %s names %v", base, path, got)
			}
			for _, tag := range []string{`rel="canonical"`, `"og:url"`, `"og:image`, "hreflang", "ld+json", "Sitemap:"} {
				if strings.Contains(body, tag) {
					t.Errorf("%q %s still has %s", base, path, tag)
				}
			}
		}
		_, page := fetchPage(t, srv.URL+"/send?lang=de")
		if !strings.Contains(page, `<html lang="de">`) || !strings.Contains(page, "hop-static") || !strings.Contains(page, `<meta property="og:title"`) {
			t.Errorf("%q: the page lost more than its address", base)
		}
		res, err := noRedirect().Get(srv.URL + "/sitemap.xml")
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 404 {
			t.Errorf("%q: sitemap.xml answers %d, want 404", base, res.StatusCode)
		}
	}
}

func TestPublicOrigin(t *testing.T) {
	for base, want := range map[string]string{
		"https://file.hel.ink": "https://file.hel.ink", "https://files.example.org/": "https://files.example.org", "http://files.example.org:8080": "http://files.example.org:8080",
		"https://203.0.113.7": "https://203.0.113.7",
		"":                    "", "files.example.org": "", "ftp://files.example.org": "", "http://localhost:8095": "", "http://filehop.localhost": "", "http://127.0.0.1:8095": "",
		"http://[::1]:8095": "", "http://10.0.0.4": "", "http://192.168.1.20:8095": "", "http://0.0.0.0:8095": "", "http://nas:8095": "", "http://nas.local": "", "http://files.lan": "", "https://files.home.arpa": "",
		"https://files.internal": "", "https://files.test": "", "https://files.invalid": "", "http://[::ffff:192.168.1.20]": "", "http://224.0.0.1": "", `https://a"b.example`: "",
	} {
		if got := publicOrigin(base); got != want {
			t.Errorf("publicOrigin(%q) = %q, want %q", base, got, want)
		}
	}
}
