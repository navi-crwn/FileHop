<p align="center">🌐 <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.de.md">Deutsch</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.ja.md">日本語</a> · <b>Português (Brasil)</b> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ru.md">Русский</a></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp"><img src="docs/readme/hero-light.webp" alt="A página inicial do FileHop: o título 'Converta qualquer coisa, e nada sai deste dispositivo' ao lado da área para soltar arquivos" width="100%"></picture></p>

<p align="center"><b>Qualquer arquivo, qualquer formato, no seu dispositivo.</b><br>O FileHop converte imagens, PDFs, tabelas, textos e arquivos compactados no seu navegador. Nada é enviado, com uma exceção opcional que você mesmo inicia (veja abaixo).</p>

<p align="center">
  <a href="https://file.hel.ink"><b>Experimente online</b></a> ·
  <a href="#hospede-você-mesmo">Hospede você mesmo</a> ·
  <a href="#o-que-ele-converte">O que ele converte</a> ·
  <a href="#perguntas-frequentes">Perguntas frequentes</a> ·
  <a href="docs/DEPLOY.md">Implantação</a> ·
  <a href="docs/TESTING.md">Testes</a> ·
  <a href="CHANGELOG.md">Histórico de mudanças</a>
</p>

<p align="center"><sub>Um único binário Go · a conversão acontece na aba do navegador · 9 idiomas · sem anúncios, sem rastreadores · gratuito e de código aberto (MIT)</sub></p>

> [!IMPORTANT]
> O FileHop não tem botão de upload porque não existe upload. Os arquivos são abertos pela File API do navegador, convertidos dentro da aba com o seu próprio processador e devolvidos como download. O servidor só entrega o app e, se você entrar, guarda a sua sessão do HOP ID. Ele nunca recebe um arquivo, com uma exceção: se quem administra o servidor ativou “Salvar no PixelHop” e você entrou na sua conta, um botão em uma imagem ou PDF pronto envia só aquele resultado, pelo servidor, para a sua biblioteca do PixelHop depois que você confirma (a página avisa ali mesmo). O FileHop não fica com ele.

O FileHop é um conversor de arquivos que você pode hospedar por conta própria. Solte os arquivos na página, escolha um formato em cada cartão (ou um para o grupo todo), clique em Converter e baixe. Ele é para quem:

- precisa de um PNG em WebP, de uma digitalização em PDF ou de um PDF separado em páginas, sem entregar o arquivo a um site,
- quer transformar CSV em JSON ou YAML (e vice-versa) sem abrir uma planilha,
- quer ver o que tem dentro de um ZIP, ou conferir o SHA-256 de um arquivo, num computador em que não pode instalar programas,
- quer passar um arquivo de um dispositivo para outro sem fazer upload: abra “Enviar para outro dispositivo” e digite o código de seis dígitos no outro dispositivo.

A instalação é um único comando. O script verifica o seu computador, faz algumas perguntas e pode conectar o FileHop a um hub de contas HOP ID:

```bash
curl -fsSL https://raw.githubusercontent.com/navi-crwn/FileHop/main/install.sh | bash
```

A partir de um clone: `./install.sh`. Atualize com `./update.sh` e remova com `./uninstall.sh`. Adicione `--yes` para aceitar todos os padrões; `--help` lista as opções. Você pode executar o `install.sh` de novo quando quiser: ele mantém o hub, a porta, o endereço, o banco de dados e a forma de execução, e pergunta antes de começar com um banco vazio.

## O que ele converte

| Categoria | Entrada | Saída |
|---|---|---|
| Imagens | PNG, JPEG, WebP, AVIF\*, GIF, BMP, TIFF, ICO, SVG, HEIC, JPEG XL, RAW† | WebP, AVIF\*, JPEG, PNG, JPEG XL, GIF, PDF |
| PDF | PDF | juntar, dividir (ZIP), girar, selecionar páginas; páginas → PNG/JPEG (ZIP) e informações do documento (JSON), também de um PDF com senha |
| Dados | CSV, TSV, JSON, YAML, XLSX | CSV, TSV, JSON, YAML |
| Texto | Markdown, HTML, texto simples | HTML, Markdown, texto simples |
| Arquivos compactados | ZIP, TAR, GZIP | ZIP (recompactado), GZIP, listagem (JSON) |
| Qualquer coisa | qualquer arquivo | ZIP, GZIP, SHA-256, BLAKE3, MD5 |

\* A saída em AVIF só aparece quando o codificador do próprio navegador consegue gravá-la. Quando não consegue, o Canvas devolve um PNG sem avisar, então o FileHop confere o resultado e esconde esse formato em vez de entregar um arquivo com o rótulo errado.

† O RAW de câmera (CR2, CR3, NEF, ARW, DNG, ORF, RW2, RAF, PEF, SRW) é convertido a partir da prévia JPEG que a câmera guardou no arquivo, não revelado a partir dos dados do sensor. HEIC e JPEG XL são lidos por motores WebAssembly (libheif, libjxl) carregados só quando um arquivo assim é solto; o HEIC é somente lido. A saída GIF mantém um quadro, até 256 cores.

**Ainda não disponível:** arquivos do Word, do PowerPoint e OpenDocument, LaTeX, arquivos RAR e 7z, vídeo e áudio.

Testado em 2026-12-28 no Chromium 159, no Firefox 161 e no motor WebKit 27.2 (36 conversões em cada um, todas aprovadas). O Safari no Mac ou no iPhone ainda não foi testado. Detalhes: [docs/TESTING.md](docs/TESTING.md).

## O que o servidor vê

- Os arquivos do próprio app (HTML, scripts, fontes). Toda requisição é da mesma origem; a página não carrega nada de nenhum outro site.
- Se você entrar com o HOP ID: o seu número HOP ID, nome e e-mail, além de um cookie de sessão. Sair, ou ser desconectado pelo hub, apaga a sessão.
- Nunca um arquivo, um nome de arquivo ou um resultado de conversão, exceto o que você mesmo envia com “Salvar no PixelHop” (só quando está ativado e você entrou na conta): esse arquivo fica na memória enquanto dura o envio, é assinado em seu nome, repassado ao PixelHop e esquecido. O FileHop nunca o grava em disco nem nos logs. (A requisição ao PixelHop leva o nome do arquivo, porque ele faz parte do caminho assinado; a requisição ao FileHop leva o nome em um cabeçalho, não no endereço.)
- Em `/send` (um arquivo direto de um dispositivo para outro): um código de sala de seis dígitos que dura pouco, as descrições de sessão dos dois dispositivos por alguns segundos enquanto eles se conectam, e os endereços IP deles. Depois disso os dispositivos conversam direto, sem o servidor; o arquivo, o nome e o tamanho nunca chegam a ele. O arquivo viaja criptografado entre os dois navegadores, e o FileHop não o examina. Você pode enviar arquivos de até 2 GB, ou 4 GB quando entrou na conta.

A página roda com isolamento entre origens (`Cross-Origin-Embedder-Policy: require-corp`) e uma Content Security Policy rígida: sem scripts inline, sem `eval`, sem hosts de terceiros.

## Hospede você mesmo

**Com o instalador** (acima): ele compila o app do navegador com Node 20.19+ e o servidor com Go 1.27+, ou usa Docker, e gera para você o `.env`, o `start.sh` e uma unit do systemd.

**Manualmente:**

```bash
npm ci && npm run build        # o app do navegador → web/dist
go build -o filehop ./cmd/filehop
FILEHOP_ADDR=127.0.0.1:8095 ./filehop
```

As configurações são variáveis de ambiente, listadas em [`deploy/filehop.env.example`](deploy/filehop.env.example). Sem `FILEHOP_SSO_URL`, o FileHop roda sem nenhuma conta, e já é um conversor completo. Com ela, as pessoas podem entrar com o HOP ID do seu hub (HEL.ink). O [docs/DEPLOY.md](docs/DEPLOY.md) explica nginx, systemd e o hub.

**Para desenvolvimento:**

```bash
npm run dev          # http://localhost:5179, só o app do navegador (Vite)
npm run local        # http://localhost:8095, o servidor Go + um hub substituto em :8097
```

O `npm run local` roda o servidor de verdade junto com o `tools/hubstub`, um pequeno substituto do hub HOP ID e do painel de controle Imperium com os mesmos formatos de comunicação. Assim dá para testar login, logout e eventos de conta numa única máquina.

## Perguntas frequentes

**Meu arquivo é enviado para algum lugar?** Não. Abra a aba Rede nas ferramentas de desenvolvedor do navegador enquanto uma conversão roda: você vê partes do app chegando deste site, e nenhum arquivo saindo. Só “Salvar no PixelHop” e “Enviar para outro dispositivo” movem um arquivo, e só quando você os usa.

**Preciso de uma conta?** Não. Todas as conversões funcionam sem conta. Um HOP ID acrescenta um painel, o envio de arquivos de até 4 GB em vez de 2 GB e “Salvar no PixelHop” onde estiver ativado.

**Qual o tamanho máximo de um arquivo?** O que a memória do seu navegador aguentar. O FileHop estima, antes de começar, a memória que uma conversão vai usar. Quando um arquivo é grande demais, o cartão diz até que tamanho aquela conversão funciona neste navegador. As somas de verificação funcionam com arquivos de qualquer tamanho. Uma lista aceita até 50 arquivos.

**Por que o AVIF não aparece no meu computador?** O seu navegador não consegue gravar AVIF. O FileHop só oferece formatos que ele realmente consegue gerar.

**As conversões são seguras para arquivos de origem desconhecida?** O FileHop trata todo arquivo como hostil: arquivos compactados são medidos antes ou durante a extração (bombas zip e caminhos `../` são recusados), o SVG é desenhado por um elemento de imagem que nunca executa scripts, e os PDFs são lidos com o pdf.js, que não executa o JavaScript do documento.

## Por dentro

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

- **O tipo vem dos bytes.** Primeiro os magic bytes, depois a extensão. Um JPEG renomeado para `.txt` abre do mesmo jeito, e o cartão mostra "Tipo diferente do nome".
- **Uma tarefa, um worker.** O pool deixa um núcleo livre para a página, cai para 2 workers em celulares e aparelhos com pouca memória e pode ser fixado em 1 nas configurações.
- **O trabalho de Canvas vai para a página quando é preciso.** O SVG precisa de um `<img>`, e navegadores sem `OffscreenCanvas` (Safari antes do 16.4) não conseguem desenhar num worker, então essas tarefas ocupam uma vaga na thread principal.
- **Nada vem de outro site.** O conversor tem cerca de 240 KB com gzip e a página, 72 KB. Os motores maiores (PDF, HEIC, JPEG XL) são carregados deste servidor na primeira vez que um arquivo precisa deles.
- **O `/send` é ponto a ponto.** Canal de dados WebRTC, um único canal ordenado e confiável, mensagens de 16 KB com dois níveis de contrapressão, SHA-256 conferido antes de oferecer o arquivo para salvar, e um número de seis dígitos que as duas pessoas comparam (fixado antes do handshake, para que o servidor de sinalização não possa escolher um certificado depois de ver o verdadeiro). Variáveis de ambiente opcionais: `FILEHOP_TRUST_PROXY=1` atrás do nginx, `FILEHOP_STUN_URLS` para STUN. Sem TURN: se dois dispositivos não conseguem se conectar, eles são avisados.
- **Para a família:** `/hop/health`, `/hop/manifest`, `/hop/stats`, `/hop/users/{sub}` e `/hop/events` respondem a chamadas assinadas do painel de controle Imperium e do hub.

Tipografia: Inter para o texto, Instrument Serif itálico para a frase de destaque, JetBrains Mono para nomes de arquivo e hashes, todas incluídas em `web/public/hop-fonts/`. Idiomas: `en, zh-CN, de, id, ja, pt-BR, es, fr, ru` em `web/src/lib/i18n/`; o `npm run lint:i18n` mantém todos em sincronia.

## Segurança, licença e histórico

Relate vulnerabilidades de forma privada: [SECURITY.md](SECURITY.md). O FileHop é licenciado sob MIT ([LICENSE](LICENSE)). Bibliotecas usadas: `pdfjs-dist` Apache-2.0 (PDFium JBIG2 BSD-3-Clause, OpenJPEG BSD-2-Clause, `qcms` MIT) · `pdf-lib` MIT · `fflate` MIT · `hash-wasm` MIT · `marked` MIT · `papaparse` MIT · `yaml` ISC · `libheif` LGPL-3.0 · `libjxl` BSD-3-Clause (via jSquash, Apache-2.0) · `utif2` MIT · `gifenc` MIT · `read-excel-file` MIT · Svelte MIT · fontes SIL OFL 1.1. Nenhum motor GPL ou AGPL está incluído; o libheif (LGPL) vai como arquivo separado e sem alterações, então pode ser substituído. O que mudou e quando: [CHANGELOG.md](CHANGELOG.md).

## Hospedagem própria

<!-- self-hosting:start -->
Tudo o que o FileHop precisa está em repositórios públicos: nenhum repositório privado, nenhum token e nenhuma conta no hel.ink. Os detalhes estão no guia da família: [docs/self-hosting.md](https://github.com/navi-crwn/HEL.ink/blob/main/docs/self-hosting.md) (em inglês).

| Peça | Para o FileHop | O que faz |
| --- | --- | --- |
| [HEL.ink](https://github.com/navi-crwn/HEL.ink) (hub, HOP ID) | Opcional: adiciona “Entrar com HOP ID” | Contas e login para todos os apps |
| [Imperium](https://github.com/navi-crwn/Imperium) | Opcional | Painel de administração de toda a família; precisa do hub |
| Fontes e blocos da família | Nada a instalar: fazem parte do FileHop | Funciona igual sem o hel.ink |

- **Ordem de instalação**: o `./install.sh` pergunta se o FileHop deve entrar num hub HOP que você já tem (`--hub existing`) ou instalar o [hub](https://github.com/navi-crwn/HEL.ink) junto com o FileHop (`--hub new`). Instalar o FileHop sozinho não é mais oferecido.
- **Configuração mínima**: `FILEHOP_BASE_URL`; com o hub: `FILEHOP_SSO_URL`, `FILEHOP_SSO_CLIENT=filehop`, `FILEHOP_SSO_SECRET`.
- **Sozinho ou na família**: o FileHop funciona sozinho, sem nenhuma conta, e já é um conversor completo. Com um hub, as pessoas podem entrar com HOP ID.
- **Sem o Imperium**: nada falta: o FileHop não guarda arquivos, e o Imperium só mostra a saúde e os números dele.
<!-- self-hosting:end -->

## A família HOP

O FileHop faz parte da família HOP, um conjunto de apps de código aberto que respeitam a privacidade e podem ser hospedados por conta própria.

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
