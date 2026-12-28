# Changelog

What changed in FileHop, written for the people who use it. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) with one addition: every release has a short title, and every item starts with the place it concerns in bold, then says what changed, what that means for you and why. The /changelog page of the site is built from this file by scripts/build-changelog.py; nothing on the page is copied from commit or pull request titles.

## [Unreleased]

## [1.6.0] - 2026-12-29 - Conversions that keep everything

### Added

- **Converting, ZIP and GZIP for every file.** Each file in the list now has a second row, "The file as it is", with ZIP, GZIP and the checksums SHA-256, BLAKE3 and MD5. "Convert all to" has ZIP and GZIP too. Before, FileHop could open a GZIP but not make one, and a photo or a PDF had no ZIP and no checksum. The packed file is the same to the last byte, so a photo packed this way keeps its location, and the card says so. How large a file may be depends on the browser and the memory of your device: about 690 MB in Firefox and Safari, and about 1.3 GB in Chrome on a computer with 8 GB of memory.
- **PDF, with a password.** Turning the pages of a protected PDF into pictures, and Info, now ask for its password. The password stays in the memory of the tab: it is not stored, not sent, and forgotten when you reload.

### Changed

- **Send and signing out, limits.** The limits against abuse (new codes, wrong codes and connections on Send, and sign-outs) now treat a home with IPv6 as one address, the way a home with IPv4 already was. Two people in the same home can still send files to each other. An answer that refuses a request also says after how many seconds to try again, and a page that connected to Send too often now says "Too many tries. Wait a minute" instead of "Lost the connection". Reason: with IPv6 one home has countless addresses, so a limit per address did not limit anything.
- **Converting, files that are too large.** When a file is too large for a conversion, the card now says so as soon as you pick the format, and up to about what size it does work in your browser. Before, it said "This device ran out of memory" after you pressed Convert, although nothing had started yet.
- **Every page, Indonesian and German.** The Indonesian texts now say "kamu" from start to end, like the other HOP apps, and use one word for a file and one for the browser, where they used two of each. Some German sentences on the home page and in Send said "Sie" while the rest said "du"; all of them say "du" now.
- **Page titles.** The title in your browser tab now names the page first and the app last, as in "Send to another device · FileHop", the way the other HOP apps write it. If you install FileHop, it is simply called FileHop.

### Fixed

- **Home page, cut-off text.** The boxes under "What goes in, what comes out" show their whole text again. They stopped at a fixed height, so the last line about hidden photo info and some of the small pictures were cut in every language, most on a phone. The boxes also say more exactly what you get: an Excel workbook gives one file per sheet for CSV and TSV, and a single file for JSON and YAML.
- **Cards, facts about a result.** The line on a finished card, such as rows and columns, characters or sheets, is in your language now. It was in English in all nine languages. Texts that count something no longer say "1 pages" or "1 files".
- **List on a phone.** The number next to the quality slider no longer slides under the X of the card. In Spanish, the button that clears all files from this tab stays inside its box. A long message at the bottom of the screen uses the width of the phone.
- **Settings, engines.** Settings said that there is nothing to download because all engines come with the page. The larger ones (PDF, HEIC, JPEG XL) load from this site the first time a file needs them, and Settings now says that.
- **Keyboard, where you are.** Every button, format, switch and link now shows a clear line around it when you reach it with the Tab key. On most buttons it was a pale glow before. In the high contrast mode of your system you now see which switch is on and which format is chosen.
- **Settings and Licenses, with the keyboard.** The Tab key stays inside these panels while they are open, and closing one brings you back to the button that opened it. Before, you could walk on into the page behind them. After "Clear all files" in Settings, the panel closes, so you see the empty list.
- **Small text.** "Done", "Type doesn't match name", the step numbers, the file types on the cards, the version numbers in the changelog and the copyright line are darker on a light page and lighter on a dark one, so they are easier to read.
- **Licenses.** The list now also names the programs that read TIFF pictures, draw the QR code and build the page.
- **What a file is.** HEIC photos with 10-bit colour were taken for MP4 films and got no picture formats. An SVG that starts with a comment or a DOCTYPE was taken for text. Both are recognised now. A BigTIFF is named as such and no longer offers formats that fail.
- **Pictures with several pages or frames.** A TIFF of several pages, as many scanners make, becomes a PDF with all of them. Before, only the first page was kept and the card said "Done". For the other formats, and for animations, the card now says that only the first picture was converted.
- **Pictures to PDF, hidden info.** A JPEG turned into a PDF no longer carries the place where it was taken, the camera or the small preview picture. FileHop promises to remove this, and every other picture format did, but here the original photo went into the PDF as it was. If you shared a PDF made from a JPEG with FileHop before this version, the location may be in it: convert the photo again with this version and share the new PDF instead.
- **Pick pages and Split, hidden pages.** The new PDF holds only the pages you picked. When a page had a link to another page, as in a table of contents, or a form that ran over several pages, those other pages were in the file too. Nobody saw them, but anyone who looked inside the file could read them.
- **Protected PDFs.** Merge, Split, Rotate and Pick pages now say that a PDF is protected. Before, they said "Done" and gave a file that no program could read. In a merge the message names the protected file. FileHop cannot change a protected PDF, so remove the protection in your PDF app first.
- **Very large pictures and pages.** A picture with more pixels than the browser or the format can hold now gets a message. Before, the result could be black, empty or cut off: WebP, for example, ends at 16,383 pixels on a side. A PDF page as large as a poster is drawn smaller instead of failing. JPEG XL works up to about 20 megapixels, where it stopped at about 12 and also spoiled the next picture.
- **CSV, numbers and phone numbers.** Negative numbers and phone numbers such as +62 812 no longer get a quote mark in front when you make a CSV or TSV. Cells that could run as a formula still get one, because a spreadsheet would run them.
- **Tables, nothing lost.** Four cases that lost data without a word now work or give a message: a CSV row longer than the first row, a CSV with a quote mark that is never closed, a JSON list that mixes different kinds of rows, and whole numbers of 16 digits or more, such as long IDs, whose last digits could change.
- **CSV, empty rows.** A row of empty cells stays in the table. Before, it was left out without a word. The line "sep=;", which some programs write at the top for Excel, now chooses the separator and no longer becomes a column.
- **JPEG XL, large pictures.** A picture with more pixels than JPEG XL can take here (about 20 megapixels) says so at once, with its own size. Before, the card worked for some seconds and then told you to close other tabs, which did not help.
- **WebP photos on their side.** A WebP that notes which way up it belongs is turned upright, as a JPEG already was.
- **ZIP with all results, and pages in a ZIP.** Three results with one name are now called same.json, same-1.json and same-2.json. The pages of a PDF with 100 pages or more sort in the right order. A very long file name keeps its ending.
- **HTML files.** HTML is no longer offered as a target for an HTML file. The result was a page inside another page.
- **Clear finished.** This button can only be pressed when something in the list is finished.
- **An address that does not exist.** The page now says so, above the home page. Before, you saw the home page without a word.
- **Your name in the account menu.** A long name in Japanese or Chinese is no longer cut in the middle of a letter.
- **Excel, times and hours.** A time such as 08:30 stays a time, and a sum of hours such as 30:05 stays 30 hours. Before, they turned into dates in 1899 and 1900. A date with a time no longer gets a Z at the end, which would mean a time zone that Excel does not know.
- **Older text files.** A CSV, text or HTML file in an older encoding keeps its letters, for example a CSV that Excel saved with accents. Before, every such letter became �, and the card still said "Done". FileHop recognises the encodings that Windows used for Western languages, Russian, Japanese and Chinese, and the card says which one it read.
- **YAML.** Words and times such as NO, yes, off and 12:30 are now written with quotes. Without them, programs that read YAML in the older way (Python's PyYAML, Ruby and others) took them for false, true and 750. A YAML file with several documents, as Kubernetes uses, is read whole and becomes a list, where it used to be called invalid, and "<<" brings in the settings of the block it points to.
- **Recognising files.** JSON files over 4 KB are recognised as JSON. A Markdown, HTML, CSV or text file with a line such as "Note:" near the top is no longer taken for YAML. Text files that Windows saves as UTF-16 are readable. A table or text that starts with the letters BM, ID3 or OTTO, such as a CSV whose first column is BMI, is no longer taken for a picture, a sound or a font. An Excel file with a password says so.
- **HTML to Markdown and plain text.** An HTML file with indented lines, which is most of them, no longer turns into code blocks. Characters written as codes, such as &eacute; or &euro;, come out as é and €, and text that shows a tag or a star, such as <script>, stays text instead of becoming a real tag. Code samples keep their lines, their language and the tags they show, tables stay tables, also with cells over several rows or columns, and numbered lists and lists inside lists keep their shape and numbers.
- **Archives.** A GZIP made of several parts is read to the end, and one that unpacks suspiciously far is stopped on the way. TAR files with long names or linked files come out right, and a TAR that was cut short is refused. An archive with a password says so instead of being called damaged. RAR and 7z files, which FileHop cannot open, no longer offer a list that always failed.
- **Your own server, search engines.** A FileHop on your own server now gives search engines and link previews its own address, the one in FILEHOP_BASE_URL. Before, the pages, robots.txt and sitemap.xml named file.hel.ink, so a search engine treated your server as a copy of that site. On localhost or in a home network the pages name no address at all.
- **Your own server, Docker.** The Docker image builds again, and the program can write its database in the data folder. The image missed the changelog and the languages, and ran as a user who was not allowed to write.
- **Save to PixelHop, clearer answers.** A suspended PixelHop account, a file PixelHop does not allow, and a PixelHop that is down, paused or full each have their own message now. If the connection breaks after the file was sent, FileHop says that the file may already be in your library, instead of "Could not save". A slow save is no longer cut off after 60 seconds, and "larger than PixelHop accepts" no longer names a limit that is not PixelHop's own. Reason: all of these ended in the same "Could not save to PixelHop".
- **Converting, when something goes wrong halfway.** A conversion worker that crashed or ran out of memory is replaced, so the files after it no longer wait forever or fail too. Stop followed at once by "Try again" no longer stops the second try. SVG files keep converting while the tab is in the background, and one that waits its turn stops when you press the X. A file that was moved or deleted after you added it, and a part of FileHop that could not be loaded, now have their own message instead of "the file is damaged".
- **Adding files.** A folder or an unreadable file among the files you drop is left out with a message, and the others are added. Before, everything after it was lost without a word. Two drops at the same moment can no longer pass the limit of 50 files.
- **Pictures to PDF, and pictures with a wrong name.** A photo taken upright no longer lies on its side in the PDF. A picture whose name does not match what it is (a PNG called photo.jpg, an SVG called logo.png) now converts instead of failing.
- **Merging PDFs.** Files dropped on the list that sets the page order are added. Before, they were ignored and the order changed instead.
- **Leaving the page.** FileHop asks before you leave with a result you have not downloaded, also when you downloaded an earlier result of the same file.
- **TAR and ZIP to ZIP.** Links become copies of the file they lead to. Before, a link became an empty file, and the card said "Done". What cannot be copied is left out, and the card says how many. Dates, permissions, empty folders and names from older programs stay as they were.
- **ZIP files.** A ZIP that holds the same name twice opens with the later one instead of being called damaged. A ZIP in the newer ZIP64 form is judged by its real size, and one with more than 65,535 files comes out whole.
- **Large tables.** Excel sheets and JSON lists with several hundred thousand rows convert instead of stopping with an error.
- **Pick pages.** The page pictures are drawn again after you choose another target and come back. Before, they were broken.
- **PDF pages as pictures.** Text now appears when the PDF names a font such as Helvetica, Arial or Times without including it, and so do scanned pages stored as fax or JPEG 2000 images. Before, the text came from the fonts of your device, or was missing when it had none that fit, and those scans came out empty. Reason: inside the converter, pdf.js could not load its own fonts and image decoders. FileHop also ships Liberation Sans 2.1.5 now, a font with the letter widths of Arial under the SIL Open Font License. All of these load only for a PDF that needs them.
- **Your own server, updating.** The update script now stops when the copy of the database fails (a full disk, a file it cannot read, a damaged copy) and shows the reason. Before, it went on with the update without a copy. It also stops when it cannot tell where the database is, for example with a named Docker volume, instead of saying that there is nothing to copy. Without sqlite3 installed, the copy now includes the newest changes that SQLite keeps in a second file. Run it with --no-backup to update without a copy. The installer follows the same rule before it joins a hub, for Docker installs too, where it skipped the copy.
- **Your own server, the settings file.** Git and the Docker build now leave the files alone that the installer writes, such as .env with the sign-in secret, the database and its copies. Before, one "git add" of everything would have put the secret into your repository.
- **Your own server, installing again.** Running install.sh a second time keeps your hub, port, address, database and way to run, also with --yes. Before, it ignored the hub you had joined and started to install a new one, and chose another port while FileHop was running. It never starts an empty database next to one that has your sign-ins, and a value with characters such as $ or " comes back as you wrote it. A new value goes to the line in use, and a comment above it that starts with the same word stays.
- **Your own server, who can read the database.** The installer makes the data folder and the database readable by you alone. Before, every user of the same computer could read who had signed in.
- **Your own server, removing.** "uninstall.sh --purge" deletes the database of FileHop and leaves other files in that folder alone. Before, it deleted the whole folder, whatever else was in it, even when that folder was a disk of its own. It lists every file by name before you agree, and what stays after. In Docker, the version FileHop shows now changes with every update.
- **Your own server, commands to copy.** The commands that the three scripts print work when a folder has a space in its name. Before, such a line could break or point at another folder. The service file starts the program from such a folder too.
- **Your own server, old or new version.** After an update the script says whether the new version answers or the old program still runs. Before, it could look finished while the old one went on.
- **Your list, with several tabs open.** Each FileHop tab now keeps its own list of files after a reload. The list of a closed tab still comes back in the next tab you open, and is removed after 7 days if you never do. Before, all tabs shared one stored list, so the tab that changed last replaced the files of the others, and a visit to Send emptied it. "Keep my list after a reload" now applies to every open tab at once: switched off, no list stays stored. If the browser cannot store your list (a private window, a full disk, more than 500 MB), leaving the page asks first. Reason: files disappeared from a list after a reload.
- **Send, a short interruption.** A device that sleeps for a few seconds or changes its network can come back, and the transfer goes on. Before, both devices said at once that the connection dropped and needed a new code. FileHop now waits up to 20 seconds.
- **Send, a file that is gone.** When a file was moved, deleted or changed after you chose it, both devices now say so and the next file goes on. Before, both kept waiting.
- **Send, drop and paste.** Files you drop or paste on the Send page now go to the other device. Before, they ended up in the list of the converter. When no device is connected yet, the page tells you to connect one first.
- **Send, transfers that stopped halfway.** A transfer to a fast device could stop for good after about 16 MB, with both screens still showing it as running. It happened when the receiving device stored a lot at once and did not report it, so the sending device kept waiting. The receiving device now always reports what it has stored. Reason: both devices were waiting for each other.
- **Signing out, what stays behind.** After you sign out, the Back button and your other FileHop tabs no longer show your name, and files you added while signed in leave the list and this browser. Before, they came back for the next person at the same computer. The same holds when another account signs in: it never sees the files of the account before it, also in a tab that was still open, and there a result you did not download goes too. Files added without signing in stay. If you sign out while another tab holds a result you did not download, it stays there until you close that tab or another account signs in, and a message says so.
- **Signing out, where you end up.** After signing out, FileHop goes on only to your HOP ID site, to an app of your family or to its own home page. Before, a prepared link could lead to any site under the same ending, for example another .co.uk address when your HOP ID runs on one.
- **Sign-in, after a suspension was lifted.** If FileHop was down while your HOP ID was suspended and reactivated, it could keep refusing you with "suspended" although your account was active again. FileHop now ignores account messages that are older than what it already knows, and signing in with HOP ID again always takes over the current state. Reason: the messages can arrive late and out of order.

## [1.5.0] - 2026-12-27 - Excel workbooks, iPhone photos and camera RAW files

FileHop now converts Excel workbooks, iPhone photos (HEIC), JPEG XL and camera RAW files, shows page pictures when you pick PDF pages, and keeps your list after a reload.

### Added

- **Data, Excel workbooks.** An Excel file (.xlsx, also .xlsm) can now be converted to CSV, JSON, TSV or YAML in your browser. A workbook with one sheet gives one file; with several sheets, CSV and TSV give a ZIP with one file per sheet, and JSON and YAML give one file with each sheet under its name. Only the values are read: a formula gives its stored result, macros never run, and cells that look like formulas are made harmless in a CSV. A damaged or password-protected workbook, or one over 200 MB once unpacked, gets a plain message. The reader (read-excel-file, MIT, about 12 KB) is loaded only when a workbook is converted. Word, PowerPoint and OpenDocument files are still not supported, and the app says so. Reason: an Excel file used to show up as a ZIP with a "not a readable ZIP" error.
- **Save to PixelHop, when it is off.** If you are signed in and "Save to PixelHop" is not turned on for this FileHop, a finished picture now has a small "Where is Save to PixelHop?" line. Opened, it says that saving straight to PixelHop is off here, that you can download the picture and upload it in PixelHop, and that the person who runs the site can turn it on, with a button to open your PixelHop when the family has one. Reason: the action was missing, with no hint why.
- **PDF, page pictures in Pick pages.** Choosing "Pick pages" now shows a small picture of each page under the page box. Tap a page to add it or take it out, and the box updates (for example 1,3,5); typing in the box still works and the pictures follow it. The pictures are drawn in your browser, nothing is uploaded, and only the first 60 pages get one so a long document cannot slow the tab down. Reason: picking pages by number meant opening the PDF somewhere else first.
- **Queue, Convert all to….** When the list holds several kinds of files (pictures, PDFs, data, text), a "Convert all to…" menu next to Convert all sets one format for every file that can become it, and says how many files that is (a PDF becomes PNG or JPEG as one picture per page). Files that cannot become that format keep their own choice, and a short message says how many. Reason: a mixed list needed a click on every card.
- **Your list, after a reload.** If you reload the page or close the tab by mistake, the files you added come back with the formats you picked, and a short message says so; convert them again to get the results. The files are kept in this browser only (never on a server), lists over 500 MB are not kept, and clearing the list removes them. Settings has a switch "Keep my list after a reload" to turn this off, and the privacy box says it in one sentence. Leaving the page while a result has not been downloaded now asks first. Reason: a reload used to empty the list without warning.
- **Cards, convert again.** A finished card keeps the other formats under "Also convert to:". Picking one adds a new card for the same file right under it, and the first result stays downloadable. Reason: converting one file to a second format meant removing it and adding it again.
- **Images, iPhone photos (HEIC).** A HEIC or HEIF photo can now be converted to JPEG, PNG, WebP and the other image formats in Chrome, Edge and Firefox, not only in Safari. FileHop only reads HEIC, it never writes it. The small reader program is downloaded the first time you drop such a photo and is then kept by the browser. Reason: photos from an iPhone were the most common file people could not convert.
- **Images, JPEG XL.** JPEG XL files can be opened and converted, and any image can be saved as JPEG XL with the quality slider. Reason: JPEG XL gives smaller files than JPEG at the same quality, but most browsers cannot read it.
- **Images, camera RAW.** RAW files from cameras (CR2, CR3, NEF, ARW, DNG, ORF, RW2, RAF, PEF, SRW) can be converted to JPEG, PNG, WebP and the rest. FileHop takes the JPEG preview that the camera stored inside the file and turns it the right way up. It does not develop the sensor data, and the card says "preview stored in the RAW file" so the result is not mistaken for a full development. Some cameras store a preview smaller than the photo (Sony about 1616 pixels wide). Reason: it is the quick way to get a usable picture out of a RAW file without special software.
- **Images, GIF.** Any image can now be saved as GIF: one picture, up to 256 colours. An animated GIF that is converted keeps only its first picture, and the card says so under the format buttons. Reason: GIF was offered as input only.
- **Cards, notes under the format buttons.** Choosing GIF or PDF for an image now shows one short line saying what to expect (one frame and 256 colours; one A4 page). The line for PDF existed in the code but had no text and was never shown. All nine languages are covered.
- **Licenses and Engine settings.** The list of libraries now includes libheif (LGPL-3.0), libjxl, UTIF and gifenc, with a sentence saying libheif is a separate unchanged file that can be replaced.

### Changed

- **Installing on your own server.** The installer now asks whether FileHop should join a HOP hub you already run or install a new HOP hub together with FileHop, and you can pick other apps to add. Installing FileHop on its own (--hub standalone) is no longer offered, and that option now says what to use instead. FileHop registers itself at the hub with php artisan hop:app-add and joins family.list, so there are no tinker lines to type and no hub .env to edit by hand. When an install that used to run on its own joins a hub, the installer first says what changes for signing in and copies the database. Updating keeps a standalone install running and offers to join a hub, and uninstalling takes FileHop off the hub.
- **Footer, "Part of HEL.ink".** The footer and the dashboard sidebar now say "Part of HEL.ink" instead of "Part of Hop Easy Link", and the link goes to the HOP ID hub this FileHop is connected to (no link without a hub). The changelog page says the same. Reason: the family is called HEL.ink everywhere else.
- **HOP family links follow your hub.** The HOP family list in the footer and the dashboard sidebar, and the Help, Terms, Announcements and "Part of" links, now go to the HOP ID hub this FileHop is connected to and to the addresses that hub gives for its apps. Apps the hub hides or has paused are left out, and without a hub the family list is not shown. Reason: on a self-hosted family these links went to the public hel.ink apps instead of your own.
- **Send, one name.** The top bar, the sidebar, the dashboard card, the home page and the footer all call it "Send to another device" now (it was Send, Send to another device, Start sending, Open Send and Send between devices), and the tab title matches. The second Send button next to "Choose files" at the top of the home page is gone; Send stays in the top bar, in its own section below and in the footer. Reason: five names made it look like five different features.
- **Home page, wording.** The home page, the privacy box and the settings speak plainly: "Your files never leave this device" instead of "Watch the Network tab", "Big files won't freeze the page" instead of "off the main thread", "Everything happens inside this browser tab" instead of File API and blob URL, and "Not supported yet: Word and PowerPoint files, OpenDocument files (.odt, .ods), RAR and 7z archives, video and audio" without pandoc, WASM or WebCodecs. "Engine & settings" is "Settings", the red "Drop everything" is "Clear all files from this tab", and the out-of-memory message no longer mentions a "max width" control that does not exist. The opening paragraph is shorter, so the drop area shows sooner on a phone. Reason: these were developer terms that told most visitors nothing.
- **Home page, converter.** The list of your files now appears right under the drop area, in its own framed box, and the page scrolls to it when you add the first file. The explanations ("Two things FileHop does", "Three steps", formats) come after it, and an empty list is not shown on the home page. The extra "Choose files" button in "Two things FileHop does" is gone. Reason: the list used to appear in the middle of the marketing text, between two explanation sections.
- **Cards, result line.** A finished card now shows the name of the file you will download (for example photo.webp) next to its size, and "pages" and "entries" are translated ("3 pages", "12 items inside"). Reason: the result said only "2.4 KB, 31% smaller", so it was not clear what came out.
- **PDF, Merge.** Merge is no longer a button on each PDF card. With two or more PDFs in the list, the PDF group shows one button, "Merge 3 PDFs into one". It opens the merge order, where you drag the files (or use the arrows) into the order the pages should come out, then press "Merge 3 PDFs" or "Don't merge". A dropped PDF now starts with nothing chosen and says "Choose what to do with this PDF"; Convert all leaves it alone until you pick something. Reason: choosing Merge on one card failed with "needs at least two PDFs" while the other PDFs were quietly split into ZIP files, because every PDF started on Split.
- **Cards, type check.** The badge "Name ≠ content" is now "Type doesn't match name", and a line under the file name says what the name claims and what the file really is (for example: the name ends in .TXT, but the file inside is PNG). Reason: the symbol did not explain itself, and the explanation was only in a tooltip that phones never show.

### Fixed

- **Cards, very large pictures.** Converting a very large picture (for example 12000 × 12000 pixels to JPEG XL) could fail with "FileHop could not convert this file" and the word "unreachable" under technical details. When the converter runs out of memory, the card now says the device ran out of memory and suggests a smaller image or closing other tabs. The original text is still under technical details.
- **Cards, damaged PDFs and Office files.** A damaged PDF showed the library's own text ("Invalid PDF structure"); it now says the PDF is damaged or not really a PDF and what to try, and a password-protected PDF says so. A .xlsx, .docx or .pptx file no longer gets a warning badge (these files are ZIP inside, which is normal) and, instead of "not a readable ZIP", the card of a Word or PowerPoint file says that these are not supported yet. Reason: the old messages blamed the wrong thing.
- **Cards, error messages.** A YAML file that could not be read showed the code err.yaml_parse instead of a sentence, and a few other failures showed a short code or an English message from a library. Every failure now shows a plain sentence in your language; the original text, when there is one, sits under "Technical details". A check now fails the build when the code asks for a sentence that is missing from the dictionary. Reason: a code tells you nothing about what to do next.
- **Images, TIFF.** TIFF files could not be opened in Chrome, Edge and Firefox even though the formats section said they could: the card showed "the browser could not decode this file". FileHop now reads TIFF itself (uncompressed and LZW were tried). Reason: Safari is the only browser that opens TIFF, so everyone else was promised something that did not work.

## [1.4.0] - 2026-11-16 - A Feedback link to tell us about problems and ideas

### Added

- **Dashboard and Send, sidebar.** The foot of the sidebar now has a Feedback link right under Help. It opens the HOP ID feedback form in a new tab, so whatever you were converting stays where it is. FileHop tells the form only which page you came from and which version you use, never a file, a send code or anything you typed. Reason: until now there was no way to report a problem or suggest an idea from inside FileHop without writing an e-mail.
- **Home page and Changelog, footer.** The same Feedback link now sits in the footer, next to Changelog and Source, for people who are not signed in. Reason: a visitor who finds a problem should be able to report it too.
- **Home page, Privacy.** One sentence under "What this page sends" explains that the Feedback link opens a form on the HOP ID site and that FileHop itself receives nothing from it; the privacy policy of HOP ID says what the form keeps and for how long. The promise above it, that a conversion sends nothing, is unchanged, and the network counter does not move when you open the link. Reason: the form is not part of FileHop, and the page should say so plainly.
- **All nine languages.** The new link and the Privacy sentence are translated into all nine languages. Where a FileHop installation is not connected to a HOP ID site, the link and the sentence do not appear at all. Reason: there is no form to open without one.

## [1.3.1] - 2026-11-16 - Real "page not found" answers, a clearer changelog description, steadier home page

### Fixed

- **Addresses that are not pages.** An address that does not exist on the site, such as /features or a mistyped link, now answers "page not found" instead of showing the home page as if it were there. You still see the FileHop screen, and it stays out of search results. Reason: search engines treated every made-up address as a real page, which cluttered the site's listing in Google.
- **Changelog, search description.** The text search engines show under the Changelog page is now a full sentence in all nine languages instead of a few words. Reason: the old line was too short to tell anyone what the page is.
- **Home page, loading.** The text under the headline no longer jumps down a moment after the page opens. The two fonts the headline uses are now requested first, so they are ready before the page is drawn. Nothing looks different once the page has loaded. Reason: the late fonts moved the text, which is what made the page feel unsteady and what Google measures.

## [1.3.0] - 2026-11-14 - One address per language, family announcements, a tidier sidebar

### Added

- **Every public page, language addresses.** Each public page now has its own address for each of the nine languages, for example /send?lang=de for the German Send page; English keeps the plain address. A link to a page in a language opens it in that language, even if your browser or your saved choice says another one, and links inside the page keep that language. The language menu keeps the address in step with your choice. Reason: search engines and people could only reach FileHop in one language per address, and a shared link could open in the wrong language.
- **Search engines, sitemap.** The site map now lists every public page together with its address in each language. Reason: so that all nine languages can be found, not only the one a crawler happened to receive.

### Changed

- **Dashboard, colours.** The bottom of the sidebar now has three colour choices, Classic, Mist and Sand, with the names in all nine languages. Mist and Sand recolour the accent and the soft background of the dashboard; Classic is the look you know. Your choice is remembered and shared with the other HOP apps that offer it; the public pages keep the classic look. Reason: one colour choice for the whole HOP family.
- **Dashboard, announcements.** The notice card now shows the announcements written once on HOP ID for all HOP apps, instead of a list kept inside FileHop. Only signed-in people see it, one notice at a time. You can close a notice and it stays away for seven days; an urgent notice cannot be closed. The text is shown in the language it was written in. If HOP ID cannot be reached nothing is shown and the dashboard is not slowed down. Reason: one place to write an announcement for every HOP app.
- **Dashboard and Send, sidebar.** The foot of the sidebar now lists Help, Terms, Privacy, Changelog, GitHub and Announcement, one under the other, followed by "Part of Hop Easy Link", the same as in the other HOP apps. Source and Licenses stay in the footer of the home page. Reason: every HOP dashboard should end in the same way, with the same words in every language.

### Fixed

- **HOP admin console, sign out everywhere.** The "end all sessions" action that FileHop already announced to the admin console now works: the account is signed out of every browser here and nothing else changes. Reason: the action was listed but nothing answered it.

## [1.2.3] - 2026-11-14 - Back to your dashboard, announcements, a calmer changelog

### Added

- **Dashboard, sidebar.** The line "Part of Hop Easy Link" now sits at the bottom of the sidebar on the dashboard and on the Send page, as in the other HOP apps. Reason: the dashboard had no such line, and it belongs with the family list.
- **Dashboard, announcements.** A notice card can appear at the top of the dashboard. You can close it and it stays away for seven days. Nothing is shown, and no space is kept, while there is no announcement. Reason: every HOP dashboard should have a place for announcements.

### Fixed

- **Home page, top bar on phones.** In French and Spanish on a 375 px wide phone the Sign in button pushed the page sideways. A long sign-in word is now shortened on phones. Reason: the page could be dragged sideways and the button was cut off.

### Changed

- **Send, changelog and the home page for signed-in people.** The logo, the Convert link, the main button, and the Back link now lead to your dashboard when you are signed in, and to the home page when you are not. The account menu on the home page has a Dashboard entry. Reason: people who opened Send from the dashboard were taken to the public home page and had no way back.
- **Changelog page.** The page now shows one card per release with what changed, where, what it means for you and why, instead of a list of pull request titles. The text of the entries is in English; the page labels are in all nine languages. Reason: the old list was hard to read and showed internal wording.
- **Changelog history.** Every earlier release was rewritten in the same plain form, and the page is up to date again (it had stopped at an older release).

## [1.2.2] - 2026-11-13 - Send several files at once, a calmer Send page

### Added

- **Home page, Send.** A "Send a file" button beside "Add files", a Send link in the top bar and a short band that explains both halves of FileHop: convert here and nothing is uploaded, send device to device and nothing is stored. The same three places are in the page that loads before the app, in every language. Reason: many visitors did not know Send existed.
- **Send, groups of files.** "Accept all" and "Decline all" deal with a whole run of offered files at once, so a folder of ten files is one press instead of ten. They only reach the group on offer; the next group, a single file or an offer from an older device asks again. A file the other device withdraws while the save window is open is dropped, so nothing is left waiting. Reason: accepting ten files one by one was tedious.
- **Send, cancel.** Every offered file has a cancel button, and "Cancel the rest" appears while more than one file is on its way. The sender sees its own queue. Reason: a long queue could not be stopped.
- **Send, save all.** "Save all" packs the files received in one go into a single ZIP on your device, up to 512 MiB; nothing is uploaded. The files are read as a stream, names that differ only in capitals are kept apart, the button says so when one file failed (for example "3 of 4"), and if the ZIP cannot be made the page says so and every file keeps its own Save link. Reason: saving many files one by one was tedious.

### Changed

- **Send, layout.** The page has two columns, Connection (code, QR code, pairing number, route) and Transfers (queue and received files), with the three "How it works" steps below. On a phone it is one column with Connection first. The words are in all nine languages. Reason: the page had empty gaps and the steps were hard to find.
- **Send, groups on the wire.** A sender now announces how many files and how many bytes are coming before the first one, so the receiver can say how much to expect and refuse a group above 512 MiB before anything is written. One file is not a group and is limited only by the per-file limit. Older devices still pair and transfer as before. Reason: the receiver could not tell how much was coming.
- **Dashboard.** The dashboard is centred in one column like the other apps, with a Send card next to the account card that says files go straight from one device to the other and are never stored. Reason: Send had no door from the dashboard.

## [1.2.1] - 2026-11-12 - Fixes for saving to PixelHop and for Send

### Fixed

- **Save to PixelHop.** The page reported a failure although PixelHop had stored the file. A stored file is now always reported as saved, and when PixelHop does not answer in time the page asks you to look in PixelHop before trying again. Reason: PixelHop answers with an address on its own link host, which FileHop did not accept.
- **Send, old codes.** The code of a device that left is dead at once, so an old QR code says the room does not exist instead of leaving the second device waiting. Opening a new code while on Send starts over with it, asking first during a pairing or a transfer. Reason: old codes kept devices waiting for nothing.
- **Send, several files.** Receiving the next file no longer deletes the earlier ones from the browser's private storage, so their Save links keep working until the page is closed. Reason: earlier files failed with "download failed".

### Changed

- **Theme and language.** The theme and the language follow the choice made in any HOP app on hel.ink. A language is stored only when you pick one; it is never guessed from the browser. Reason: a choice made in one app was not followed in the next.
- **Home page and Send, first view.** The page is drawn in your theme and language before the app loads, so it is readable at once and by search engines; without scripts it says that FileHop needs JavaScript. Reason: the page used to be blank until the app arrived.

## [1.2.0] - 2026-11-12 - Send a file from one device to another

### Added

- **Send.** A new page, Send, sends a file straight from one device to another. Nothing is uploaded or stored; the server only introduces the two browsers. A room is a six-digit code, valid for ten minutes, for exactly two devices. Pairing is by QR code or by typing the code, and guests can send. Reason: people wanted to move a file between their own devices without an upload.
- **Send, pairing check.** Both people compare a six-digit number and press Match; no file can flow before both have. Reason: this shows that nobody sits between the two devices.
- **Send, transfer.** Files travel over one reliable connection with flow control, a check of every file against what the sender announced, and an explicit accept, decline or cancel for each file. A file that does not match is never offered for saving. Reason: files must arrive complete and unchanged.
- **Send, saving.** Files are saved through the browser's save window where it exists, otherwise through the browser's private storage, otherwise from memory up to 512 MiB. Reason: browsers differ in how they can write large files.
- **Send, names and failures.** File names from the other device are cleaned before they are shown. After 20 seconds without a connection the page stops and offers three ways out (same Wi-Fi, a phone hotspot, PixelHop or NoteHop), and a warning that files are not scanned is always on screen. Reason: unclear failures and unsafe names.
- **Save to PixelHop.** A finished image or PDF can be saved to your PixelHop library, for signed-in people only. It asks first, in nine languages, and says that this one file passes through the FileHop server and is not kept. Reason: people wanted converted images in their library.

### Changed

- **Texts about uploads.** The hero, privacy text and dashboard card now name this one optional exception to "nothing is uploaded", in nine languages. Reason: the old wording was no longer fully true.
- **Toast after adding files.** It reads "Files added: 3" instead of "1 files added" in English, German, Portuguese, Spanish and French. Reason: wrong grammar.

## [1.1.0] - 2026-11-11 - Dashboard, changelog page and PayHop

### Added

- **Dashboard.** Signed-in people get a dashboard with the same converter workspace without the marketing page, a sidebar with the HOP family and a top bar with the main action, language, theme and account. A guest who opens it is sent through sign-in and comes back to it. Reason: members should not wade through the marketing page.
- **Changelog page.** FileHop has its own changelog page in nine languages, light and dark. Reason: people could not see what changed.
- **Family.** PayHop appears in the family lists, and a sitemap helps search engines find the home page and the changelog. Reason: PayHop joined the family.

### Fixed

- **Signed-in account.** FileHop could keep showing an account that the browser was no longer signed in with at HOP ID. After five minutes the next page load asks the hub quietly: the same account keeps the session, another account replaces it, and a signed-out hub ends it. If the hub cannot be reached, the existing session stays trusted. Reason: switching accounts in another tab left FileHop on the old one.

### Changed

- **Settings.** The settings button is gone from the top bar; settings stay one tap away in the footer, the hero button and the account menu. Reason: the top bar should hold only the main action, language, theme and account.
- **File rows.** Every file row has an X button that removes the file before it is processed, stops it while it runs, or drops a finished row without touching a download already made. Reason: the old separate buttons were confusing.
- **Top bar.** The family app grid was removed from the top bar; the family list stays in the footer. Reason: the family rule for dashboards.
- **Home page.** The format boxes fill whole rows and no box stands alone. Reason: an uneven layout.

## [1.0.0] - 2026-11-10 - Sign in with HOP ID and a calmer look

### Added

- **Sign-in.** You can sign in with HOP ID; converting still works without an account. Signing out at the hub signs you out of FileHop too. Reason: one account for the whole family.
- **Account control.** The top bar shows a sign-in button or the account menu when sign-in is available, with errors in your language. Reason: people need a way in and out.
- **Family integration.** FileHop talks to the family's administration app and to the hub for account changes, and offers a health check. Reason: the administrators need to see and manage accounts.
- **Footer.** The footer starts with the HOP ID mark and "Part of Hop Easy Link". Reason: the family look.
- **Installing.** One-command install, update and uninstall scripts. Reason: easier self-hosting.

### Changed

- **Look.** The header and footer show the mark and the app name in the app's own typeface; the formats section is one grid with a small scene in each box; the top bar uses the family language menu; controls follow one standard; surfaces use a flat style as an optional Clean style in settings. Reason: FileHop looked different from the other apps.
- **Icons.** Install icons for phones and computers match the family mark. Reason: the old icons did not match.
- **Dialogs.** "Drop everything" and "Clear finished" ask first, with the shared HOP dialog. Reason: one click could discard work.
- **Phones.** The top bar is one row on phones. Reason: it wrapped onto two rows.

### Fixed

- **Sign-out.** The sign-out link returns you to FileHop. Reason: people ended up on the hub.
- **Merging PDFs.** Only the PDFs set to merge are merged, and a group keeps one merge through retries and late joiners. Reason: other PDFs were merged by mistake.
- **Older browsers.** Image conversion and PDF to picture failed in browsers without a certain canvas feature (Safari before 16.4); those jobs now run on the page. Reason: the conversion simply failed there.

## [0.1.0] - 2026-11-08 - The first converter

### Added

- **Converter.** The first FileHop: images, PDF, data, text, archives and hashes converted in the browser tab, in nine languages, with nothing stored on the server. Reason: a private converter that never uploads files.
