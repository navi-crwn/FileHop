<p align="center">🌐 <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.de.md">Deutsch</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <b>Русский</b></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp"><img src="docs/readme/hero-light.webp" alt="Главная страница FileHop: заголовок «Конвертируйте что угодно, и ничто не покинет это устройство» рядом с зоной для перетаскивания файлов" width="100%"></picture></p>

<p align="center"><b>Любой файл, любой формат, на вашем устройстве.</b><br>FileHop конвертирует изображения, PDF, таблицы, текст и архивы прямо в браузере. Ничего не загружается на сервер, за одним необязательным исключением, которое запускаете вы сами (см. ниже).</p>

<p align="center">
  <a href="https://file.hel.ink"><b>Попробовать онлайн</b></a> ·
  <a href="#свой-сервер">Свой сервер</a> ·
  <a href="#что-он-конвертирует">Что он конвертирует</a> ·
  <a href="#частые-вопросы">Частые вопросы</a> ·
  <a href="docs/DEPLOY.md">Развёртывание</a> ·
  <a href="docs/TESTING.md">Тестирование</a> ·
  <a href="CHANGELOG.md">Список изменений</a>
</p>

<p align="center"><sub>Один бинарный файл на Go · конвертация идёт во вкладке браузера · 9 языков · без рекламы и трекеров · бесплатно и с открытым кодом (MIT)</sub></p>

> [!IMPORTANT]
> У FileHop нет кнопки загрузки, потому что никакой загрузки нет. Файлы открываются через File API браузера, конвертируются во вкладке силами вашего процессора и возвращаются вам в виде скачивания. Сервер отдаёт само приложение и, если вы вошли, хранит вашу сессию HOP ID. Файлов он не получает, с одним исключением: если владелец сервера включил «Сохранить в PixelHop» и вы вошли в аккаунт, кнопка на готовой картинке или PDF после вашего подтверждения отправляет этот один результат через сервер в вашу библиотеку PixelHop (страница говорит об этом там же). FileHop его не хранит.

FileHop — это конвертер файлов, который можно развернуть у себя. Перетащите файлы на страницу, выберите формат на каждой карточке (или один для всей группы), нажмите «Конвертировать» и скачайте результат. Он пригодится тем, кому нужно:

- превратить PNG в WebP, скан в PDF или разбить PDF на страницы, не отдавая файл какому-то сайту,
- перевести CSV в JSON или YAML (и обратно) без электронных таблиц,
- заглянуть внутрь ZIP или проверить SHA-256 файла на компьютере, где нельзя ничего устанавливать,
- перенести файл с одного устройства на другое, никуда его не загружая: откройте «Отправить на другое устройство» и введите шестизначный код на втором устройстве.

Установка — одна команда. Скрипт проверит ваш компьютер, задаст несколько вопросов и может подключить FileHop к хабу аккаунтов HOP ID:

```bash
curl -fsSL https://raw.githubusercontent.com/navi-crwn/FileHop/main/install.sh | bash
```

Из клона репозитория: `./install.sh`. Обновление — `./update.sh`, удаление — `./uninstall.sh`. Добавьте `--yes`, чтобы принять все значения по умолчанию; `--help` покажет список параметров. `install.sh` можно запускать повторно в любое время: хаб, порт, адрес, база данных и способ запуска сохраняются, а перед началом с пустой базой скрипт спросит.

## Что он конвертирует

| Категория | На входе | На выходе |
|---|---|---|
| Изображения | PNG, JPEG, WebP, AVIF\*, GIF, BMP, TIFF, ICO, SVG, HEIC, JPEG XL, RAW† | WebP, AVIF\*, JPEG, PNG, JPEG XL, GIF, PDF |
| PDF | PDF | объединение, разделение (ZIP), поворот, выбор страниц; страницы → PNG/JPEG (ZIP) и сведения о документе (JSON), в том числе из PDF с паролем |
| Данные | CSV, TSV, JSON, YAML, XLSX | CSV, TSV, JSON, YAML |
| Текст | Markdown, HTML, обычный текст | HTML, Markdown, обычный текст |
| Архивы | ZIP, TAR, GZIP | ZIP (перепакованный), GZIP, список содержимого (JSON) |
| Что угодно | любой файл | ZIP, GZIP, SHA-256, BLAKE3, MD5 |

\* Вывод в AVIF предлагается, только если собственный кодировщик браузера умеет его записывать. Если не умеет, Canvas молча возвращает PNG, поэтому FileHop проверяет результат и скрывает этот формат, а не отдаёт вам файл с неверной подписью.

† RAW камеры (CR2, CR3, NEF, ARW, DNG, ORF, RW2, RAF, PEF, SRW) конвертируется из JPEG-превью, которое камера сохранила в файле, а не проявляется из данных сенсора. HEIC и JPEG XL читают движки WebAssembly (libheif, libjxl), которые загружаются только когда такой файл брошен на страницу; HEIC только читается. GIF на выходе — один кадр, до 256 цветов.

**Пока нет:** файлов Word, PowerPoint и OpenDocument, LaTeX, архивов RAR и 7z, видео и аудио.

Проверено 2026-12-28 в Chromium 159, Firefox 161 и на движке WebKit 27.2 (по 36 конвертаций в каждом, все успешны). Safari на Mac или iPhone ещё не проверялся. Подробности: [docs/TESTING.md](docs/TESTING.md).

## Что видит сервер

- Файлы самого приложения (HTML, скрипты, шрифты). Все запросы идут к тому же источнику; страница ничего не загружает с других сайтов.
- Если вы входите через HOP ID: ваш номер HOP ID, имя и email, а также cookie сессии. Выход из аккаунта или выход по команде хаба удаляет сессию.
- Ни файла, ни имени файла, ни результата конвертации сервер не видит. Исключение одно: файл, который вы сами отправляете кнопкой «Сохранить в PixelHop» (только если она включена и вы вошли в аккаунт). Он находится в памяти, пока идёт отправка, подписывается от вашего имени, передаётся в PixelHop и забывается. FileHop не записывает его ни на диск, ни в журнал. (В строке запроса к PixelHop есть имя файла, потому что оно входит в подписанный путь; в запросе к самому FileHop имя передаётся в заголовке, а не в адресе.)
- На `/send` (файл напрямую с одного устройства на другое): шестизначный код комнаты, который живёт недолго, описания сеансов обоих устройств на те несколько секунд, пока они соединяются, и их IP-адреса. Дальше устройства общаются напрямую, без сервера; файл, его имя и размер до сервера не доходят. Файл идёт между двумя браузерами в зашифрованном виде, и FileHop его не проверяет. Отправлять можно файлы до 2 ГБ, а после входа в аккаунт до 4 ГБ.

Страница работает в режиме cross-origin isolation (`Cross-Origin-Embedder-Policy: require-corp`) со строгой Content Security Policy: никаких встроенных скриптов, никакого `eval`, никаких сторонних хостов.

## Свой сервер

**С установщиком** (см. выше): он соберёт браузерное приложение на Node 20.19+ и сервер на Go 1.27+ или воспользуется Docker, а также создаст для вас `.env`, `start.sh` и юнит systemd.

**Вручную:**

```bash
npm ci && npm run build        # браузерное приложение → web/dist
go build -o filehop ./cmd/filehop
FILEHOP_ADDR=127.0.0.1:8095 ./filehop
```

Настройки задаются переменными окружения, их список — в [`deploy/filehop.env.example`](deploy/filehop.env.example). Без `FILEHOP_SSO_URL` FileHop работает вообще без аккаунтов, и это уже полноценный конвертер. С ней пользователи смогут входить через HOP ID с вашего хаба (HEL.ink). Про nginx, systemd и хаб рассказано в [docs/DEPLOY.md](docs/DEPLOY.md).

**Для разработки:**

```bash
npm run dev          # http://localhost:5179, только браузерное приложение (Vite)
npm run local        # http://localhost:8095, сервер на Go + хаб-заглушка на :8097
```

`npm run local` запускает настоящий сервер вместе с `tools/hubstub` — небольшой заменой хаба HOP ID и панели управления Imperium с теми же форматами обмена. Так вход, выход и события аккаунта можно проверить на одной машине.

## Частые вопросы

**Мой файл куда-то отправляется?** Нет. Откройте вкладку «Сеть» в инструментах разработчика браузера во время конвертации: вы увидите части приложения, которые загружаются с этого сайта, и ни одного исходящего файла. Файл передают только «Сохранить в PixelHop» и «Отправить на другое устройство», и только когда вы сами ими пользуетесь.

**Нужен ли аккаунт?** Нет. Все конвертации работают и без него. HOP ID добавляет личную панель, отправку файлов до 4 ГБ вместо 2 ГБ и «Сохранить в PixelHop» там, где эта функция включена.

**Какого размера может быть файл?** Настолько большого, насколько позволяет память браузера. FileHop заранее оценивает, сколько памяти понадобится. Если файл слишком велик, на карточке написано, до какого размера эта конвертация работает в этом браузере. Контрольные суммы считаются для файла любого размера. В списке может быть до 50 файлов.

**Почему на моём компьютере нет AVIF?** Ваш браузер не умеет записывать AVIF. FileHop предлагает только те форматы, которые действительно может создать.

**Безопасно ли конвертировать файлы из ненадёжных источников?** FileHop считает каждый файл потенциально враждебным: архивы измеряются до распаковки или во время неё (zip-бомбы и пути `../` отклоняются), SVG рисуется через элемент изображения, который никогда не выполняет скрипты, а PDF читаются с помощью pdf.js, который не запускает JavaScript из документа.

## Как это устроено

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

- **Тип определяется по байтам.** Сначала сигнатура файла, потом расширение. JPEG, переименованный в `.txt`, всё равно откроется, а на карточке появится «Тип не совпадает с именем».
- **Одна задача — один воркер.** Пул оставляет одно ядро для страницы, на телефонах и устройствах с малым объёмом памяти снижает число воркеров до 2, а в настройках его можно зафиксировать на 1.
- **Работа с Canvas переходит на страницу, когда без этого никак.** SVG нужен `<img>`, а браузеры без `OffscreenCanvas` (Safari до 16.4) не умеют рисовать в воркере, поэтому такие задачи занимают один слот в основном потоке.
- **С других сайтов ничего не загружается.** Конвертер занимает около 240 КБ в gzip, страница 72 КБ. Большие движки (PDF, HEIC, JPEG XL) загружаются с этого сервера, когда файлу впервые понадобится такой движок.
- **`/send` работает напрямую между устройствами.** Канал данных WebRTC, один упорядоченный надёжный канал, сообщения по 16 КБ с двумя уровнями контроля потока, проверка SHA-256 до того, как файл предложат сохранить, и шестизначное число, которое сверяют оба человека (оно фиксируется до рукопожатия, поэтому сигнальный сервер не может подобрать сертификат, увидев настоящее число). Необязательные переменные окружения: `FILEHOP_TRUST_PROXY=1` за nginx, `FILEHOP_STUN_URLS` для STUN. TURN нет: если устройства не могут соединиться, им об этом сообщают.
- **Для семейства:** `/hop/health`, `/hop/manifest`, `/hop/stats`, `/hop/users/{sub}` и `/hop/events` отвечают на подписанные запросы от панели управления Imperium и хаба.

Шрифты: Inter для текста, курсив Instrument Serif для акцентной фразы, JetBrains Mono для имён файлов и хешей; все они лежат в `web/public/hop-fonts/`. Языки: `en, zh-CN, de, id, ja, pt-BR, es, fr, ru` в `web/src/lib/i18n/`; `npm run lint:i18n` следит, чтобы они не расходились.

## Безопасность, лицензия и история

Об уязвимостях сообщайте конфиденциально: [SECURITY.md](SECURITY.md). FileHop распространяется по лицензии MIT ([LICENSE](LICENSE)). Используемые библиотеки: `pdfjs-dist` Apache-2.0 (PDFium JBIG2 BSD-3-Clause, OpenJPEG BSD-2-Clause, `qcms` MIT) · `pdf-lib` MIT · `fflate` MIT · `hash-wasm` MIT · `marked` MIT · `papaparse` MIT · `yaml` ISC · `libheif` LGPL-3.0 · `libjxl` BSD-3-Clause (через jSquash, Apache-2.0) · `utif2` MIT · `gifenc` MIT · `read-excel-file` MIT · Svelte MIT · шрифты SIL OFL 1.1. Движков под GPL или AGPL нет; libheif (LGPL) лежит отдельным неизменённым файлом, его можно заменить. Что и когда менялось: [CHANGELOG.md](CHANGELOG.md).

## Собственный хостинг

<!-- self-hosting:start -->
Всё, что нужно FileHop, лежит в публичных репозиториях: не нужны ни приватный репозиторий, ни токен, ни учётная запись на hel.ink. Подробности — в руководстве по семейству: [docs/self-hosting.md](https://github.com/navi-crwn/HEL.ink/blob/main/docs/self-hosting.md) (на английском).

| Компонент | Для FileHop | Зачем |
| --- | --- | --- |
| [HEL.ink](https://github.com/navi-crwn/HEL.ink) (хаб, HOP ID) | Необязательно: добавляет «Войти через HOP ID» | Учётные записи и вход для всех приложений |
| [Imperium](https://github.com/navi-crwn/Imperium) | Необязательно | Панель администратора для всего семейства; нужен хаб |
| Шрифты и плитки семейства | Ничего устанавливать не нужно: они входят в FileHop | Без hel.ink работает так же |

- **Порядок установки**: `./install.sh` спрашивает, подключить ли FileHop к уже работающему хабу HOP (`--hub existing`) или установить [хаб](https://github.com/navi-crwn/HEL.ink) вместе с FileHop (`--hub new`). Установка FileHop отдельно больше не предлагается.
- **Минимальные настройки**: `FILEHOP_BASE_URL`; с хабом: `FILEHOP_SSO_URL`, `FILEHOP_SSO_CLIENT=filehop`, `FILEHOP_SSO_SECRET`.
- **Отдельно или в семействе**: FileHop работает отдельно вообще без учётных записей и уже является полноценным конвертером. С хабом можно входить через HOP ID.
- **Без Imperium**: ничего не теряется: FileHop не хранит файлы, а Imperium лишь показывает его состояние и цифры.
<!-- self-hosting:end -->

## Семейство HOP

FileHop входит в семейство HOP — набор приложений с открытым кодом, которые уважают приватность и которые можно развернуть у себя.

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
