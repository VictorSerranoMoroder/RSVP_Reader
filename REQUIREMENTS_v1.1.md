# RSVP Reader: Requirements Specification v1.1

| Field   | Value                                   |
|---------|-----------------------------------------|
| Product | RSVP Reader (web app)                   |
| Version | 1.1 (draft)                             |
| Date    | 2026-12-14                              |
| Status  | Draft for review                        |
| Extends | [REQUIREMENTS.md](REQUIREMENTS.md) (v1.0) |

---

## 1. Overview

This document lists **only the additions and changes** in v1.1. Everything in v1.0 still applies unless a section here says otherwise. Requirement IDs, priorities (**M** = Must, **S** = Should, **C** = Could) and terms (phrase, anchor letter, WPM, …) are the same as in v1.0.

v1.1 adds two new ways to get reading material into a library:

1. **Calibre server:** connect to a Calibre content server, browse and search its library, and import books from it.
2. **URL to article:** turn a web page into a clean, readable article that contains only the real article text (no ads, menus, scripts or other page clutter), ready to read with RSVP.

Imported books and articles are normal library items. All v1.0 features apply to them: RSVP reading, saved progress, themes, admin library management and per-user isolation.

### 1.1 Out of scope (v1.1)

- Writing changes back to Calibre (metadata, deletions, uploads). The Calibre connection is **read-only**, except for the optional progress sync in FR-CAL-14.
- Converting Calibre formats other than EPUB and PDF (MOBI, AZW3, …). See open question 1.
- Getting past paywalls, logins or bot checks on websites.
- Reading-list services (Pocket, Instapaper, …) and RSS feeds.

---

## 2. Calibre server integration (CAL)

The server connects to a [Calibre content server](https://manual.calibre-ebook.com/server.html) over HTTP(S). It uses the server's OPDS catalogue and/or its JSON (AJAX) API to browse the library and download book files. Every request to Calibre is made **by the RSVP Reader server**, never by the browser. This keeps Calibre credentials off the user's device and avoids CORS problems.

### 2.1 Connections

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-CAL-01 | A **Calibre connection** has a display name, a base URL (e.g. `http://calibre:8080`), an optional username and password, an optional Calibre library ID (for servers that serve several libraries), and a "verify TLS certificate" switch (on by default). | M |
| FR-CAL-02 | **Admins** can create **shared connections** and choose who can use each one: all users or selected users. Users see the connection but never its credentials. | M |
| FR-CAL-03 | **Users** can add **personal connections** that only they (and admins) can see. Admins can turn this off for everyone (setting `ALLOW_USER_CALIBRE_CONNECTIONS`, default on). | S |
| FR-CAL-04 | A **Test connection** action checks that the server can be reached, the credentials work, and the library can be read. It shows a clear success or error message (cannot reach host, TLS error, 401 bad credentials, not a Calibre server, timeout). | M |
| FR-CAL-05 | Connection passwords are **encrypted at rest** (e.g. AES-256-GCM, with a key from `ENCRYPTION_KEY`). They are never returned by the API or written to logs. | M |
| FR-CAL-06 | Both HTTP Basic and HTTP Digest authentication are supported, since Calibre's server can use either. | M |
| FR-CAL-07 | Calibre servers often run on the local network or in the same Docker network. Private and internal addresses are therefore **allowed** for Calibre connections. Only admins can create connections that point at the app's own loopback address. | M |

### 2.2 Browsing and importing

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-CAL-10 | Users can browse a connection's library with cover thumbnails, title, author, series and available formats. The list loads page by page (infinite scroll or pagination) so libraries with 10,000+ books stay fast. | M |
| FR-CAL-11 | Users can **search** (title, author, tags, series) and **filter or sort** (author, series, tags, date added, title) using Calibre's own search. | M |
| FR-CAL-12 | Users can **import** one book, or several at once, into their RSVP library. The import downloads the **EPUB** if there is one, otherwise the **PDF**. Books with neither format are shown but cannot be imported, with an "Unsupported formats: MOBI, AZW3" label. | M |
| FR-CAL-13 | Imported books go through the normal v1.0 processing (FR-LIB-03…07). Calibre's metadata (title, authors, series and number, tags, description, cover) is used instead of what is read from the file, because Calibre's is usually more accurate. | M |
| FR-CAL-14 | *Optional progress sync:* when the admin turns it on for a connection and the Calibre library has a suitable custom column (e.g. `#read_progress`, integer 0–100), the reading % is written to that column for the imported book. Off by default. | C |
| FR-CAL-15 | Each imported book remembers where it came from (connection, Calibre library ID, Calibre book ID, format, last-modified time in Calibre). Importing the same book again does **not** create a duplicate: the user is offered **Open existing** or **Re-import**. | M |
| FR-CAL-16 | Books already in the user's RSVP library are marked "In library" in the Calibre browser. | S |
| FR-CAL-17 | **Check for updates:** for a book imported from Calibre, the user (or an admin) can re-download it if it has changed in Calibre. Reading progress is moved to the new version by matching the text (with chapter + % as a fallback). | C |
| FR-CAL-18 | If a connection is deleted or can't be reached, books already imported **stay readable**, because the RSVP Reader keeps its own copy. | M |
| FR-CAL-19 | Admins can browse any connection and import books **straight into another user's library** (extends FR-ADM-06). These imports are recorded in the audit log. | S |
| FR-CAL-20 | Requests to Calibre have a timeout (default 20 s) and at most 3 parallel downloads per user. Bulk imports run as background jobs and show progress for each book. | M |

---

## 3. URL to article (ART)

A user gives a URL. The server fetches the page, finds the **main article text**, strips everything else, and saves the result as an **article** in the user's library.

### 3.1 Adding an article

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-ART-01 | Users can add an article by pasting a URL into an **Add from URL** box in the library. | M |
| FR-ART-02 | The PWA registers as a **Web Share Target**, so on mobile a page can be shared from the browser straight to RSVP Reader. | S |
| FR-ART-03 | A **bookmarklet** (or a browser extension in a later version) sends the current page's URL to the app. | C |
| FR-ART-04 | Before saving, the user sees a **preview**: title, byline, site, estimated reading time at their WPM, and the cleaned text. They can **Save**, **Save & read now** or **Cancel**. | S |
| FR-ART-05 | In the preview, the user can remove unwanted paragraphs (e.g. a leftover "Subscribe to our newsletter" block) before saving. | C |
| FR-ART-06 | **Paste text** fallback: if a URL can't be fetched or cleaned (paywall, login, bot check), the user can paste the article text and set a title by hand. | S |
| FR-ART-07 | Adding the same URL again (compared after normalising the URL and removing tracking parameters such as `utm_*`, `fbclid`, `gclid`) offers **Open existing** or **Fetch again**. | S |

### 3.2 Fetching

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-ART-10 | Only `http` and `https` URLs are accepted. | M |
| FR-ART-11 | The server fetches the page with a fixed, honest User-Agent (e.g. `RSVPReader/1.1 (+self-hosted)`), a timeout (default 15 s), at most 5 redirects, and a maximum response size (default 10 MB). Character encodings are detected from the headers, `<meta charset>` or by sniffing. | M |
| FR-ART-12 | **SSRF protection:** article fetches must **not** reach loopback, private (RFC 1918), link-local (incl. `169.254.169.254` cloud metadata), CGNAT, multicast or IPv6 ULA addresses, or the app's own host or ports. The check is done **after DNS resolution and again on every redirect**. The connection must be made to the IP address that was checked, so DNS rebinding can't get around it. Admins can allow chosen private hosts with `ARTICLE_FETCH_ALLOWLIST`. | M |
| FR-ART-13 | Only HTML pages (`text/html`, `application/xhtml+xml`) are turned into articles. A URL that points straight at a **PDF or EPUB** file is offered as a normal book import, with the same size and type checks as v1.0 uploads. Other content types are rejected with a clear message. | S |
| FR-ART-14 | **Multi-page articles:** when the page has a `rel="next"` link or a common pagination pattern, up to 10 following pages are fetched and joined into one article. | C |
| FR-ART-15 | **JavaScript-rendered pages:** if a page's HTML has almost no text (e.g. under 200 words) and looks like a client-side app, a headless-browser renderer can be used, when one is configured. It runs as a separate, optional container (see §5). Without it, the user gets a clear error and the paste-text option. | C |
| FR-ART-16 | Cookies are not stored between fetches, and no user credentials are ever sent to the target site. | M |

### 3.3 Extracting and cleaning the text

The result must contain **only the meaningful text of the article**. The extractor uses a proven readability-style algorithm (e.g. Mozilla Readability, Trafilatura, or equivalent) and then applies the cleaning rules below.

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-ART-20 | **Main content detection:** find the main article body by scoring the text density, link density and structure of each section of the page. Use `<article>`, `<main>`, `itemprop="articleBody"` and schema.org `Article` data when present. | M |
| FR-ART-21 | **Removed completely**, with their text: `<script>`, `<style>`, `<noscript>`, `<iframe>`, `<svg>`, `<canvas>`, `<form>`, `<button>`, `<input>`, `<nav>`, `<header>`/`<footer>` outside the article, `<aside>`, and any HTML comments. | M |
| FR-ART-22 | **Removed as clutter:** ads and sponsored blocks; cookie and consent banners; newsletter and subscribe prompts; share and social buttons; "Related", "Recommended", "Read more" and "Most popular" lists; comment sections; author bio boxes after the article; breadcrumbs; tag clouds; "Advertisement" labels; and hidden items (`hidden`, `aria-hidden="true"`, `display:none` in inline styles). Detection uses element structure, class/id patterns (e.g. `ad-`, `promo`, `sponsor`, `share`, `related`, `newsletter`, `cookie`, `comments`) and how many links a block contains. | M |
| FR-ART-23 | **Kept structure:** headings, paragraphs, lists (each item becomes its own phrase), blockquotes, and line breaks inside poems or verse. Headings and paragraph ends are kept as phrase boundaries (same as FR-LIB-05). | M |
| FR-ART-24 | **Non-text content:** images, videos and embeds are dropped. Their captions are dropped by default (setting: keep captions). **Code blocks** and **tables** cannot be read well with RSVP, so each is replaced with one short marker phrase (`[Code block skipped]`, `[Table skipped]`). The full article view (FR-ART-32) still shows them. | M |
| FR-ART-25 | **Inline clean-up:** footnote and reference markers (`[1]`, `[citation needed]`, `↩`) are removed. Links keep their text but lose the URL. Bare URLs inside the text are shortened to their domain. Emoji used as decoration can be removed (setting, default keep). | S |
| FR-ART-26 | **Text normalisation:** HTML entities are decoded and text is put in Unicode NFC form. Spacing is made consistent (no tabs, no runs of spaces, no zero-width or soft-hyphen characters). Words joined only by markup (e.g. `word</span><span>word`) are kept apart. Repeated title or lead paragraph lines are removed. | M |
| FR-ART-27 | **Boilerplate at the edges:** standard lines at the start and end of the article such as "Share this article", "Follow us on…", "© 2026 …", "Updated 3 hours ago", "Photo: …" and "Sign up for…" are removed. | S |
| FR-ART-28 | **Quality check:** if the cleaned text is under 150 words, or most of it is link text, the extraction is marked **Low confidence**. The user is warned in the preview and offered the paste-text option. It is not saved silently. | M |
| FR-ART-29 | The cleaned text is stored as **sanitised, simple HTML** (only `h1–h6, p, ul, ol, li, blockquote, br, em, strong`), and the RSVP word list (tokens) is made from it. The raw fetched HTML is **not** stored by default (setting: keep a raw snapshot for re-extraction). | M |

### 3.4 Article metadata and library

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-ART-30 | Each article stores: title, byline/author, site name, source URL (normalised), canonical URL, publication date, language (detected when not declared), word count, date added, and a lead image used as the cover (downloaded with the same SSRF rules; a site favicon or a generated cover when there is none). Metadata comes from Open Graph, schema.org JSON-LD and `<meta>` tags, in that order. | M |
| FR-ART-31 | Articles appear in the library with an **Article** label and can be filtered by type (Books / Articles / All). They can be sorted and searched like books. | M |
| FR-ART-32 | Besides RSVP, an article has a **full article view**: a calm, typeset reading page that uses the current theme, with an **Open original** link. | S |
| FR-ART-33 | Articles have no table of contents. If the article has 3 or more headings, those headings are used as chapters for FR-RDR-31. | S |
| FR-ART-34 | Reading progress, themes, the speed dial, phrase navigation, hold to pause, admin management and per-user isolation all work for articles exactly as for books. | M |
| FR-ART-35 | Users can **archive** finished articles to keep them out of the main library view, and turn on automatic archiving when an article is finished. | C |

---

## 4. Changes to existing requirements

| v1.0 ID | Change |
|---------|--------|
| FR-LIB-01 | Besides file upload, items can also be added **from Calibre** (§2) or **from a URL** (§3). |
| FR-LIB-08 / FR-LIB-09 | Library items show their source (Upload / Calibre / Web). The library can be filtered by source and type. |
| FR-ADM-06 | Admins can also import from Calibre and add URL articles into another user's library. |
| FR-ADM-09 | The audit log also records Calibre connection create/edit/delete and admin imports into other users' libraries. |
| NFR-SEC-02 | Calibre connections follow the same ownership rules as books. Shared connections are visible only to the users the admin chose. |
| NFR-PERF-03 | Fetching and cleaning an article (without the headless renderer) takes **under 5 s** for a typical news or blog page, not counting network time. |

---

## 5. Data model changes

```
Book (extended)
  + item_type        (book | article)
  + source_type      (upload | calibre | url | paste)
  + source_ref       (json)
        calibre: { connection_id, library_id, calibre_book_id, format, calibre_last_modified }
        url:     { original_url, normalized_url, canonical_url, site_name, fetched_at,
                   extraction_confidence (high|low) }
  + published_at     (nullable)
  + archived         (bool)
  + series, series_index, tags[], description   (nullable; filled from Calibre)

CalibreConnection
  id, name, base_url, library_id (nullable), username (nullable),
  password_encrypted (nullable), auth_type (auto|basic|digest), verify_tls (bool),
  scope (shared|personal), owner_id → User (personal only),
  allowed_user_ids[] (shared only; empty = all users),
  progress_sync_column (nullable), created_at, updated_at, last_ok_at, last_error

ImportJob
  id, user_id → User, target_user_id → User, kind (calibre|url),
  status (queued|running|done|failed), items (json: per-item status/error),
  created_at, finished_at
```

## 6. API additions (outline)

| Method & path | Purpose |
|---------------|---------|
| `GET,POST /api/calibre/connections` · `PATCH,DELETE /api/calibre/connections/{id}` | List / create / edit / delete connections (shared ones only by admin) |
| `POST /api/calibre/connections/{id}/test` | Test a connection |
| `GET /api/calibre/connections/{id}/books?q=&sort=&page=` | Browse and search the Calibre library |
| `GET /api/calibre/connections/{id}/books/{calibreId}/cover` | Cover thumbnail (passed through the server) |
| `POST /api/calibre/connections/{id}/import` | Import book(s) `{ calibre_ids[], target_user_id? }` → `ImportJob` |
| `POST /api/articles/preview` | `{ url }` or `{ title, text }` → cleaned preview (not saved) |
| `POST /api/articles` | Save an article from a preview or URL `{ url | preview_id, removed_blocks[]?, target_user_id? }` |
| `POST /api/books/{id}/refresh` | Re-import from Calibre / fetch the URL again |
| `GET /api/import-jobs/{id}` | Import job status |
| `GET /share-target` | PWA Web Share Target endpoint (opens the Add-from-URL preview) |

## 7. Deployment changes

### 7.1 New environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `ENCRYPTION_KEY` | *(required if any Calibre connection has a password)* | 32-byte key (base64) used to encrypt stored credentials |
| `ALLOW_USER_CALIBRE_CONNECTIONS` | `true` | Whether users may add personal Calibre connections |
| `CALIBRE_TIMEOUT_S` | `20` | Timeout for Calibre requests |
| `ARTICLE_FETCH_TIMEOUT_S` | `15` | Timeout for article fetches |
| `ARTICLE_MAX_SIZE_MB` | `10` | Maximum article page size |
| `ARTICLE_FETCH_ALLOWLIST` | *(empty)* | Comma-separated private hosts/CIDRs that article fetches may reach |
| `ARTICLE_KEEP_RAW_HTML` | `false` | Keep a raw HTML snapshot of each article |
| `RENDERER_URL` | *(empty)* | Optional headless-browser renderer service (FR-ART-15) |

### 7.2 docker-compose

- The docs show how to connect to a Calibre server running **in the same Compose project** (e.g. a `calibre` service reached as `http://calibre:8080` on the internal network) and one running **elsewhere on the network**.
- An optional `renderer` service (headless Chromium) is added under a Compose **profile** (`docker compose --profile renderer up -d`). It sits on an internal network only, and only the app can reach it.
- The extra content-extraction libraries must not grow the main image by more than about 50 MB. The headless browser is never part of the main image.

---

## 8. Acceptance criteria

1. **Calibre connect:** an admin adds a shared connection to a password-protected Calibre server. **Test connection** succeeds. A wrong password shows "Invalid credentials". The password never appears in any API response or log.
2. **Calibre visibility:** a shared connection limited to user A is visible to A and not to B. B's personal connection is not visible to A.
3. **Calibre browse:** browsing a library of 10,000+ books loads its first page in under 2 s. Searching `author:"Le Guin"` returns only matching books.
4. **Calibre import:** importing a book that has EPUB and PDF uses the EPUB. Title, author, series and cover come from Calibre. The book is readable with RSVP. Importing it again offers "Open existing" and creates no duplicate.
5. **Calibre unsupported:** a book with only MOBI shows "Unsupported formats: MOBI" and cannot be imported.
6. **Calibre offline:** after the Calibre server is stopped, books imported earlier still open and keep their progress.
7. **Article cleaning:** a test set of at least 20 saved real-world pages (news sites with ads, blogs, Wikipedia, documentation, Medium-style platforms, pages with cookie banners and comment sections) is processed. For each page:
   - the result contains the article's body paragraphs (≥ 95 % of the reference text, by words);
   - it contains **none** of the page's ad text, menu items, cookie banner text, share labels, "Related articles" titles or comments (≤ 2 % extra words compared with the reference);
   - it contains no HTML tags, entities, script or CSS fragments.
8. **SSRF:** these are all rejected with "Address not allowed", including when reached through a redirect or a DNS name that points to them: `http://127.0.0.1/`, `http://localhost:8080/`, `http://169.254.169.254/latest/meta-data/`, `http://10.0.0.5/` and `http://[::1]/`.
9. **Low confidence:** a URL to a login page or a page that is mostly links shows the Low confidence warning and offers the paste-text option.
10. **Share target:** on Android Chrome with the PWA installed, sharing a web page to RSVP Reader opens the article preview with that URL.
11. **Parity:** an article supports every v1.0 reader scenario (anchor letter, hold to pause, phrase navigation, speed dial, saved progress, themes).

---

## 9. Open questions

1. **Calibre format conversion:** should books that only have MOBI/AZW3/etc. be converted, either by asking the Calibre server to convert them or with an `ebook-convert` sidecar container?
2. **Progress sync to Calibre (FR-CAL-14):** is writing to a custom column wanted, and should it be one column per RSVP user?
3. **Headless renderer (FR-ART-15):** is the extra resource cost (about 300–500 MB RAM) acceptable, or should it stay out of scope?
4. **Article retention:** should archived articles be deleted automatically after N days?
5. **Calibre auto-sync:** should a chosen Calibre shelf or tag be imported automatically into a user's library on a schedule?
