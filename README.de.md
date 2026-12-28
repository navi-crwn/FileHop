<p align="center">🌐 <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b>Deutsch</b> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ru.md">Русский</a></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp"><img src="docs/readme/hero-light.webp" alt="Die Startseite von FileHop: die Überschrift „Alles umwandeln, und nichts verlässt dieses Gerät“ neben der Ablagefläche" width="100%"></picture></p>

<p align="center"><b>Jede Datei, jedes Format, auf deinem Gerät.</b><br>FileHop wandelt Bilder, PDFs, Tabellen, Text und Archive in deinem Browser um. Nichts wird hochgeladen, mit einer freiwilligen Ausnahme, die du selbst startest (siehe unten).</p>

<p align="center">
  <a href="https://file.hel.ink"><b>Online ausprobieren</b></a> ·
  <a href="#selbst-betreiben">Selbst betreiben</a> ·
  <a href="#was-es-umwandelt">Was es umwandelt</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="docs/DEPLOY.md">Bereitstellung</a> ·
  <a href="docs/TESTING.md">Tests</a> ·
  <a href="CHANGELOG.md">Änderungen</a>
</p>

<p align="center"><sub>Eine Go-Binärdatei · die Umwandlung läuft im Browser-Tab · 9 Sprachen · keine Werbung, keine Tracker · kostenlos und Open Source (MIT)</sub></p>

> [!IMPORTANT]
> FileHop hat keinen Upload-Button, weil es keinen Upload gibt. Dateien werden über die File API des Browsers geöffnet, im Tab mit deiner eigenen CPU umgewandelt und als Download zurückgegeben. Der Server liefert die App aus und hält, wenn du dich anmeldest, deine HOP-ID-Sitzung. Eine Datei bekommt er nie, mit einer Ausnahme: Wenn der Betreiber „In PixelHop speichern“ eingeschaltet hat und du angemeldet bist, schickt eine Schaltfläche an einem fertigen Bild oder PDF genau dieses eine Ergebnis über den Server in deine PixelHop-Bibliothek, nachdem du es bestätigt hast (die Seite sagt das direkt an dieser Stelle). FileHop behält es nicht.

FileHop ist ein Dateikonverter, den du selbst betreiben kannst. Dateien auf die Seite ziehen, auf jeder Karte ein Format wählen (oder eines für die ganze Gruppe), auf „Umwandeln“ drücken, herunterladen. Gedacht ist es für Leute, die:

- ein PNG als WebP, einen Scan als PDF oder ein PDF in Einzelseiten brauchen und die Datei keiner Website geben wollen,
- CSV in JSON oder YAML umwandeln (und zurück), ohne eine Tabellenkalkulation zu öffnen,
- sehen wollen, was in einem ZIP steckt, oder die SHA-256 einer Datei prüfen möchten, auf einem Rechner, auf dem sie nichts installieren dürfen,
- eine Datei von einem Gerät auf ein anderes bringen wollen, ohne sie hochzuladen: „An ein anderes Gerät senden“ öffnen und den sechsstelligen Code auf dem anderen Gerät eingeben.

Die Installation ist ein einziger Befehl. Das Skript prüft deinen Rechner, stellt ein paar Fragen und kann FileHop mit einem HOP-ID-Konto-Hub verbinden:

```bash
curl -fsSL https://raw.githubusercontent.com/navi-crwn/FileHop/main/install.sh | bash
```

Aus einem Klon: `./install.sh`. Aktualisieren mit `./update.sh`, entfernen mit `./uninstall.sh`. Mit `--yes` werden alle Standardwerte übernommen; `--help` listet die Optionen auf. Du kannst `install.sh` jederzeit noch einmal starten: Hub, Port, Adresse, Datenbank und Startart bleiben, und das Skript fragt, bevor es mit einer leeren Datenbank beginnt.

## Was es umwandelt

| Kategorie | Eingabe | Ausgabe |
|---|---|---|
| Bilder | PNG, JPEG, WebP, AVIF\*, GIF, BMP, TIFF, ICO, SVG, HEIC, JPEG XL, RAW† | WebP, AVIF\*, JPEG, PNG, JPEG XL, GIF, PDF |
| PDF | PDF | zusammengeführt, geteilt (ZIP), gedreht, Seitenauswahl; Seiten → PNG/JPEG (ZIP) und Dokumentinfo (JSON), auch aus einem PDF mit Passwort |
| Daten | CSV, TSV, JSON, YAML, XLSX | CSV, TSV, JSON, YAML |
| Text | Markdown, HTML, reiner Text | HTML, Markdown, reiner Text |
| Archive | ZIP, TAR, GZIP | ZIP (neu gepackt), GZIP, Inhaltsliste (JSON) |
| Alles | jede Datei | ZIP, GZIP, SHA-256, BLAKE3, MD5 |

\* AVIF wird nur angeboten, wenn der eigene Encoder des Browsers es schreiben kann. Canvas liefert stillschweigend ein PNG, wenn es das nicht kann. Deshalb prüft FileHop das Ergebnis und blendet das Zielformat lieber aus, statt dir eine falsch beschriftete Datei zu geben.

† Kamera-RAW (CR2, CR3, NEF, ARW, DNG, ORF, RW2, RAF, PEF, SRW) wird aus der JPEG-Vorschau umgewandelt, die die Kamera in der Datei abgelegt hat, nicht aus den Sensordaten entwickelt. HEIC und JPEG XL liest FileHop mit WebAssembly-Engines (libheif, libjxl), die erst geladen werden, wenn eine solche Datei abgelegt wird; HEIC wird nur gelesen. Die GIF-Ausgabe behält ein Bild mit bis zu 256 Farben.

**Noch nicht dabei:** Word-, PowerPoint- und OpenDocument-Dateien, LaTeX, RAR- und 7z-Archive, Video und Audio.

Getestet am 2026-12-28 in Chromium 159, Firefox 161 und der WebKit-Engine 27.2 (je 36 Umwandlungen, alle bestanden). Safari auf Mac oder iPhone wurde noch nicht getestet. Details: [docs/TESTING.md](docs/TESTING.md).

## Was der Server sieht

- Die eigenen Dateien der App (HTML, Skripte, Schriften). Jede Anfrage ist same-origin; die Seite lädt nichts von anderen Websites.
- Wenn du dich mit HOP ID anmeldest: deine HOP-ID-Nummer, deinen Namen und deine E-Mail-Adresse sowie ein Sitzungs-Cookie. Abmelden, oder vom Hub abgemeldet werden, löscht die Sitzung.
- Niemals eine Datei, einen Dateinamen oder ein Umwandlungsergebnis, außer der einen Datei, die du selbst mit „In PixelHop speichern“ schickst (nur wenn das eingeschaltet ist und du angemeldet bist): Sie liegt für die Dauer der Übertragung im Arbeitsspeicher, wird in deinem Namen signiert, an PixelHop weitergegeben und vergessen. FileHop schreibt sie nie auf die Festplatte oder ins Protokoll. (Die Anfrage an PixelHop enthält den Dateinamen, weil er Teil des signierten Pfads ist; bei der Anfrage an FileHop selbst steht er in einem Header, nicht in der Adresse.)
- Auf `/send` (eine Datei direkt von einem Gerät zum anderen): einen kurzlebigen sechsstelligen Raumcode, für ein paar Sekunden die Sitzungsbeschreibungen beider Geräte, während sie sich verbinden, und ihre IP-Adressen. Danach sprechen die Geräte direkt miteinander, ohne den Server; die Datei, ihr Name und ihre Größe erreichen ihn nie. Die Datei wandert verschlüsselt zwischen den beiden Browsern, und FileHop prüft sie nicht auf Schadsoftware. Du kannst Dateien bis 2 GB senden, angemeldet bis 4 GB.

Die Seite läuft cross-origin-isoliert (`Cross-Origin-Embedder-Policy: require-corp`) mit einer strengen Content Security Policy: keine Inline-Skripte, kein `eval`, keine Drittanbieter-Hosts.

## Selbst betreiben

**Mit dem Installer** (siehe oben): Er baut die Browser-App mit Node 20.19+ und den Server mit Go 1.27+ oder nutzt Docker, und er schreibt `.env`, `start.sh` und eine systemd-Unit für dich.

**Von Hand:**

```bash
npm ci && npm run build        # die Browser-App → web/dist
go build -o filehop ./cmd/filehop
FILEHOP_ADDR=127.0.0.1:8095 ./filehop
```

Einstellungen sind Umgebungsvariablen, aufgelistet in [`deploy/filehop.env.example`](deploy/filehop.env.example). Ohne `FILEHOP_SSO_URL` läuft FileHop ganz ohne Konten und ist trotzdem ein vollständiger Konverter. Mit der Variable können sich Leute über deinen Hub (HEL.ink) mit HOP ID anmelden. [docs/DEPLOY.md](docs/DEPLOY.md) behandelt nginx, systemd und den Hub.

**Für die Entwicklung:**

```bash
npm run dev          # http://localhost:5179, nur die Browser-App (Vite)
npm run local        # http://localhost:8095, der Go-Server + ein Ersatz-Hub auf :8097
```

`npm run local` startet den echten Server zusammen mit `tools/hubstub`, einem kleinen Ersatz für den HOP-ID-Hub und das Imperium-Kontrollpanel mit denselben Datenformaten. So lassen sich Anmelden, Abmelden und Kontoereignisse auf einem einzigen Rechner ausprobieren.

## FAQ

**Wird meine Datei irgendwohin geschickt?** Nein. Öffne während einer Umwandlung den Netzwerk-Tab in den Entwicklertools deines Browsers: Du siehst Teile der App, die von dieser Website geladen werden, und keine Datei, die hinausgeht. Nur „In PixelHop speichern“ und „An ein anderes Gerät senden“ bewegen eine Datei, und nur, wenn du sie benutzt.

**Brauche ich ein Konto?** Nein. Jede Umwandlung funktioniert ohne. Eine HOP ID bringt ein Dashboard, das Senden von Dateien bis 4 GB statt 2 GB und „In PixelHop speichern“, wo das eingeschaltet ist.

**Wie groß darf eine Datei sein?** So groß, wie der Speicher deines Browsers es zulässt. FileHop schätzt vor dem Start, wie viel Speicher eine Umwandlung braucht. Ist eine Datei zu groß, sagt die Karte, bis zu welcher Größe diese Umwandlung in diesem Browser funktioniert. Prüfsummen gehen bei jeder Größe. Eine Liste fasst bis zu 50 Dateien.

**Warum fehlt AVIF auf meinem Rechner?** Dein Browser kann kein AVIF schreiben. FileHop bietet nur Formate an, die es tatsächlich erzeugen kann.

**Sind die Umwandlungen bei Dateien unbekannter Herkunft sicher?** FileHop behandelt jede Datei als feindlich: Archive werden vor oder während dem Entpacken vermessen (Zip-Bomben und `../`-Pfade werden abgelehnt), SVG wird über ein Bildelement gezeichnet, das nie Skripte ausführt, und PDFs werden mit pdf.js gelesen, das kein JavaScript aus dem Dokument ausführt.

## Unter der Haube

```
web/src/App.svelte (queue UI)
   └── Queue (web/src/lib/store/queue.svelte.ts)   $state array of $state jobs
         └── Pool (web/src/lib/core/pool.ts)       one Worker per slot, sized by the machine
               └── convert.worker.ts              runJob() → engines
                     ├── run/image.ts              canvas + createImageBitmap + pdf-lib, plus libheif / libjxl / UTIF (WebAssembly, on demand) and gifenc
                     ├── run/pdf.ts                pdf.js (read) + pdf-lib (write)
                     ├── run/data.ts               papaparse / yaml / read-excel-file, one table model
                     ├── run/text.ts               marked, and a DOM-free HTML → Markdown rule set
                     ├── run/archive.ts            fflate, with our own reader and writer for the ZIP directory and TAR (core/zip.ts)
                     └── run/hash.ts               hash-wasm, 8 MB chunks

cmd/filehop          the server: web/dist embedded, headers, HOP ID sign-in, /hop/*
internal/app         routes, sign-in, the HOP App Protocol handlers
internal/db          SQLite: accounts, sessions, handled event ids (no files)
internal/hop         HOP App Protocol v1, the same as NoteHop's
```

- **Der Typ kommt aus den Bytes.** Zuerst die Magic Bytes, dann die Endung. Ein in `.txt` umbenanntes JPEG öffnet sich trotzdem, und die Karte zeigt „Typ passt nicht zum Namen“.
- **Eine Aufgabe, ein Worker.** Der Pool lässt der Seite einen Kern frei, geht auf Handys und Geräten mit wenig Speicher auf 2 Worker herunter und lässt sich in den Einstellungen auf 1 festlegen.
- **Canvas-Arbeit wandert auf die Seite, wenn es sein muss.** SVG braucht ein `<img>`, und Browser ohne `OffscreenCanvas` (Safari vor 16.4) können in einem Worker nicht zeichnen. Solche Aufgaben belegen deshalb einen Platz im Haupt-Thread.
- **Nichts kommt von einer anderen Website.** Der Konverter ist etwa 240 KB gzip groß, die Seite 72 KB. Die größeren Engines (PDF, HEIC, JPEG XL) lädt der Browser von diesem Server, sobald eine Datei sie zum ersten Mal braucht.
- **`/send` läuft Peer-to-Peer.** WebRTC-Datenkanal, ein geordneter, zuverlässiger Kanal, Nachrichten von 16 KB mit zwei Stufen Backpressure, SHA-256 wird geprüft, bevor eine Datei zum Speichern angeboten wird, und eine sechsstellige Zahl, die beide Personen vergleichen (vor dem Handshake festgelegt, damit der Vermittlungsserver kein Zertifikat auswählen kann, nachdem er die echte Zahl gesehen hat). Optionale Umgebungsvariablen: `FILEHOP_TRUST_PROXY=1` hinter nginx, `FILEHOP_STUN_URLS` für STUN. Kein TURN: Können sich zwei Geräte nicht verbinden, wird das gesagt.
- **Für die Familie:** `/hop/health`, `/hop/manifest`, `/hop/stats`, `/hop/users/{sub}` und `/hop/events` beantworten signierte Aufrufe vom Imperium-Kontrollpanel und vom Hub.

Schrift: Inter für Text, Instrument Serif kursiv für die Akzentphrase, JetBrains Mono für Dateinamen und Hashes, alle mitgeliefert in `web/public/hop-fonts/`. Sprachen: `en, zh-CN, de, id, ja, pt-BR, es, fr, ru` in `web/src/lib/i18n/`; `npm run lint:i18n` hält sie im Gleichschritt.

## Sicherheit, Lizenz und Verlauf

Sicherheitslücken bitte vertraulich melden: [SECURITY.md](SECURITY.md). FileHop steht unter der MIT-Lizenz ([LICENSE](LICENSE)). Die verwendeten Bibliotheken: `pdfjs-dist` Apache-2.0 (PDFium JBIG2 BSD-3-Clause, OpenJPEG BSD-2-Clause, `qcms` MIT) · `pdf-lib` MIT · `fflate` MIT · `hash-wasm` MIT · `marked` MIT · `papaparse` MIT · `yaml` ISC · `libheif` LGPL-3.0 · `libjxl` BSD-3-Clause (über jSquash, Apache-2.0) · `utif2` MIT · `gifenc` MIT · `read-excel-file` MIT · Svelte MIT · Schriften SIL OFL 1.1. Keine GPL- oder AGPL-Engine ist enthalten; libheif (LGPL) liegt als eigene, unveränderte Datei bei und lässt sich austauschen. Was sich wann geändert hat: [CHANGELOG.md](CHANGELOG.md).

## Selbst hosten

<!-- self-hosting:start -->
Alles, was FileHop braucht, liegt in öffentlichen Repositorys: kein privates Repository, kein Token und kein hel.ink-Konto. Details stehen in der Familienanleitung: [docs/self-hosting.md](https://github.com/navi-crwn/HEL.ink/blob/main/docs/self-hosting.md) (Englisch).

| Baustein | Für FileHop | Wozu |
| --- | --- | --- |
| [HEL.ink](https://github.com/navi-crwn/HEL.ink) (Hub, HOP ID) | Optional: ergänzt „Mit HOP ID anmelden“ | Konten und Anmeldung für alle Apps |
| [Imperium](https://github.com/navi-crwn/Imperium) | Optional | Admin-Panel für die ganze Familie; braucht den Hub |
| Familien-Schriften und -Kacheln | Nichts zu installieren: sie sind Teil von FileHop | Ohne hel.ink genauso |

- **Reihenfolge**: `./install.sh` fragt, ob FileHop einem HOP-Hub beitritt, den du schon betreibst (`--hub existing`), oder den [Hub](https://github.com/navi-crwn/HEL.ink) zusammen mit FileHop installiert (`--hub new`). FileHop ganz allein zu installieren wird nicht mehr angeboten.
- **Mindest-Einstellungen**: `FILEHOP_BASE_URL`; mit Hub: `FILEHOP_SSO_URL`, `FILEHOP_SSO_CLIENT=filehop`, `FILEHOP_SSO_SECRET`.
- **Allein oder in der Familie**: FileHop läuft allein ganz ohne Konten und ist so ein vollständiger Konverter. Mit einem Hub kann man sich mit HOP ID anmelden.
- **Ohne Imperium**: es fehlt nichts: FileHop speichert keine Dateien, und Imperium zeigt nur Zustand und Zahlen.
<!-- self-hosting:end -->

## Die HOP-Familie

FileHop gehört zur HOP-Familie, einer Reihe datenschutzfreundlicher, selbst hostbarer Open-Source-Apps.

<!-- hop-family:start -->
<!-- Generated from HEL.ink resources/hop-assets/apps.source.json; edit there, then run scripts/hop_assets.py build. -->
| App | Address | Repository | What it does |
| --- | --- | --- | --- |
| **HOP ID** | [hel.ink](https://hel.ink) · accounts at `hub.hel.ink` | [navi-crwn/HEL.ink](https://github.com/navi-crwn/HEL.ink) | One account for every HOP app. |
| **LinkHop** | [link.hel.ink](https://link.hel.ink) · `hel.ink/l/…` | [navi-crwn/LinkHop](https://github.com/navi-crwn/LinkHop) | Short links, QR codes and click analytics. |
| **BioHop** | [bio.hel.ink](https://bio.hel.ink) · `hel.ink/b/…` | [navi-crwn/BioHop](https://github.com/navi-crwn/BioHop) | One link-in-bio page for everything you do. |
| **PixelHop** | [pixel.hel.ink](https://pixel.hel.ink) · `p.hel.ink/…` | [navi-crwn/PixelHop](https://github.com/navi-crwn/PixelHop) | Image hosting with albums and direct links. |
| **NoteHop** | [note.hel.ink](https://note.hel.ink) · `n.hel.ink/…` | [navi-crwn/NoteHop](https://github.com/navi-crwn/NoteHop) | Encrypted notes you share with a link. |
| **FileHop** | [file.hel.ink](https://file.hel.ink) | [navi-crwn/FileHop](https://github.com/navi-crwn/FileHop) | Convert files in your browser; nothing is uploaded. |
| **PayHop** | [pay.hel.ink](https://pay.hel.ink) | [navi-crwn/PayHop](https://github.com/navi-crwn/PayHop) | Make a payment QR and split a bill; nothing leaves your browser. |
| **Imperium** | not public-facing: optional, for admins | [navi-crwn/Imperium](https://github.com/navi-crwn/Imperium) | The HOP control panel. |
<!-- hop-family:end -->
