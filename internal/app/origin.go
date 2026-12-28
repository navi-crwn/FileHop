package app

import (
	"bytes"
	"net"
	"net/url"
	"regexp"
	"strings"
)

/*
The address this installation is found at. Search engines and link previews
read it in canonical, og:url, og:image, the language alternates, the app data,
robots.txt and sitemap.xml. index.html and robots.txt are written for the public
site; the server puts its own address (FILEHOP_BASE_URL) in that place. On an
address nobody outside can open (localhost, a home network) it leaves them out.
*/

// publicOrigin is the base address when people outside can open it, "" otherwise.
func publicOrigin(base string) string {
	base = strings.TrimRight(base, "/")
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || strings.ContainsAny(base, "\"'<>&?# ") {
		return ""
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() {
			return ""
		}
		return base
	}
	if !strings.Contains(host, ".") || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return ""
	}
	return base
}

var pageOGImageRe = regexp.MustCompile(`<meta property="og:image(?::[a-z]+)?" content="[^"]*">\n?`)

// siteIndex is index.html with this installation's address in place of the one it was written with.
func siteIndex(index []byte, origin string) []byte {
	m := pageOriginRe.FindSubmatch(index)
	if m == nil {
		return index
	}
	if origin == "" {
		index = pageOGImageRe.ReplaceAllLiteral(index, nil)
		return pageOGURLRe.ReplaceAllLiteral(pageCanonRe.ReplaceAllLiteral(index, nil), nil)
	}
	return bytes.ReplaceAll(index, m[1], []byte(origin))
}

// siteRobots is robots.txt with the address of this installation's sitemap, or without one.
func siteRobots(robots []byte, origin string) []byte {
	i := bytes.Index(robots, []byte("Sitemap: "))
	if i < 0 {
		return robots
	}
	if origin == "" {
		return append(bytes.TrimRight(bytes.Clone(robots[:i]), "\n"), '\n')
	}
	return append(bytes.Clone(robots[:i]), "Sitemap: "+origin+"/sitemap.xml\n"...)
}
