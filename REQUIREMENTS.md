# RSVP Reader: Requirements Specification

| Field   | Value                          |
|---------|--------------------------------|
| Product | RSVP Reader (web app)          |
| Version | 1.0 (draft)                    |
| Date    | 2026-12-14                     |
| Status  | Draft for review               |

---

## 1. Overview

RSVP Reader is a self-hosted web application for reading PDF and EPUB books with **Rapid Serial Visual Presentation (RSVP)**. RSVP shows text one word at a time at a fixed point on the screen, so the reader's eyes don't have to move across lines. The app runs on a server as a Docker deployment. Users sign in with a username and password. Each user has a private library, and reading progress is saved. An administrator manages user accounts and can manage any user's library.

### 1.1 Goals

- Fast, comfortable reading of PDF and EPUB books with RSVP.
- A modern, clean, responsive UI that works on phones, tablets and desktops.
- Each user's library and reading progress are saved on the server, so the user can carry on from any device.
- Simple self-hosting with a single `docker compose up`.

### 1.2 Out of scope (v1)

- Books with DRM.
- OCR for scanned or image-only PDFs. These are detected and reported to the user (see FR-LIB-07).
- Public sign-up or social features (sharing, comments).
- Native mobile apps. The web app must work well in mobile browsers and may be installable as a PWA.

### 1.3 Glossary

| Term | Definition |
|------|------------|
| **RSVP** | Rapid Serial Visual Presentation: showing words one after another at a fixed position. |
| **Anchor letter** | The letter in each word that the eye fixes on (also called the Optimal Recognition Point, ORP). It is shown in the theme's accent color and always sits at the same screen position. |
| **Phrase** | A sentence: a run of words that ends with sentence-ending punctuation (`.` `!` `?` `…` and their closing quotes or brackets), or the end of a paragraph. Phrases longer than a set maximum (default 40 words) are split at the nearest clause break (`,` `;` `:` `—`). |
| **WPM** | Words per minute, the base reading speed. |
| **Position** | The index of the current word in a book's token stream. |

---

## 2. User roles

| Role | Description |
|------|-------------|
| **User** | Signs in, manages their own library, reads books, and changes their own preferences and password. |
| **Admin** | Has every User permission. Also creates, edits, disables and deletes user accounts, resets passwords, and views and manages any user's library (upload, delete, reset progress). |

- At least one admin account must always exist. The system must not allow the last admin to be deleted, disabled or demoted.
- The first admin account is created when the app first starts, from environment variables (see §7.3).

---

## 3. Functional requirements

Priority: **M** = Must, **S** = Should, **C** = Could.

### 3.1 Authentication (AUTH)

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-AUTH-01 | Users sign in with a username and password. There is no self-registration; accounts are created only by an admin. | M |
| FR-AUTH-02 | Passwords are stored only as salted hashes (Argon2id preferred, bcrypt acceptable). | M |
| FR-AUTH-03 | Sessions use secure, `HttpOnly`, `SameSite=Lax` (or stricter) cookies. Sessions expire after a configurable idle time (default 30 days with "Remember me", 24 h without). | M |
| FR-AUTH-04 | Users can sign out. Signing out ends the session on the server. | M |
| FR-AUTH-05 | Users can change their own password. They must enter their current password to do so. | M |
| FR-AUTH-06 | Sign-in attempts are rate-limited per IP address and per username (for example, 5 failures lead to a lockout that grows longer with each failure). | M |
| FR-AUTH-07 | Passwords must be at least 10 characters long. The minimum length is configurable. | M |
| FR-AUTH-08 | When an admin resets a user's password, the user must choose a new password at their next sign-in. | S |
| FR-AUTH-09 | A user can see and end their own active sessions (device, last seen). | C |

### 3.2 Administration (ADM)

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-ADM-01 | Admins can list all users with their username, role, status (active/disabled), created date, last sign-in, number of books and storage used. | M |
| FR-ADM-02 | Admins can create users (username, initial password, role). | M |
| FR-ADM-03 | Admins can edit a user's username and role, and enable or disable the account. Disabling an account ends all of that user's sessions straight away. | M |
| FR-ADM-04 | Admins can reset a user's password. | M |
| FR-ADM-05 | Admins can delete a user. The admin must confirm, and can choose to delete the user's books or move them to another user. | M |
| FR-ADM-06 | Admins can open any user's library and upload, rename, edit metadata of, or delete books in it. | M |
| FR-ADM-07 | Admins can reset or clear a user's reading progress for any book. | M |
| FR-ADM-08 | Admins can set a storage quota for each user (default unlimited). Uploads that would go over the quota are rejected with a clear message. | S |
| FR-ADM-09 | Admin actions (user create/edit/delete, password reset, changes to another user's library) are written to an audit log with the time, the admin and the target. Admins can view the log in the UI. | S |
| FR-ADM-10 | Admin pages are reachable only by admins. The server enforces this on every request; hiding the pages in the UI is not enough. | M |

### 3.3 Library (LIB)

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-LIB-01 | Users can upload `.pdf` and `.epub` files by file picker or drag-and-drop. Several files can be uploaded at once, with a progress bar for each. | M |
| FR-LIB-02 | The maximum upload size is configurable (default 200 MB per file). | M |
| FR-LIB-03 | The server checks each file's real type (magic bytes), not only its extension, and rejects files that are invalid or not supported. | M |
| FR-LIB-04 | After upload, the server extracts the metadata (title, author, language, cover) and the text, splits the text into words and phrases, and stores the result. Processing runs in the background, and the UI shows its status (Processing / Ready / Failed). | M |
| FR-LIB-05 | EPUB: text is read in spine order, and the table of contents is kept for chapter navigation. Markup is removed. Paragraph and heading boundaries are kept as phrase boundaries. | M |
| FR-LIB-06 | PDF: text is read from the text layer in reading order. Repeated running headers and footers and page numbers are removed where they can be detected. Words split by a hyphen at a line break are joined back together. The PDF outline (bookmarks) is used as chapters when it exists. | M |
| FR-LIB-07 | If a PDF has no text that can be extracted, it is marked **"No text layer (scanned PDF)"** and the user is told. | M |
| FR-LIB-08 | The library shows books as a grid (covers) or a list. Each book shows its title, author, progress % and last-read date. | M |
| FR-LIB-09 | Users can search the library by title or author, and sort it by recently read, recently added, title, author or progress. | M |
| FR-LIB-10 | Users can edit a book's title and author and replace its cover. | S |
| FR-LIB-11 | Users can delete books from their own library. The user must confirm. Deleting a book also deletes its saved progress. | M |
| FR-LIB-12 | Users can download the original file. | S |
| FR-LIB-13 | Users can mark a book as Finished or Unread, and filter the library by status. | C |
| FR-LIB-14 | Users can put books on shelves or tags. | C |

### 3.4 RSVP reader (RDR)

#### 3.4.1 Display

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-RDR-01 | The reader shows one word at a time in a fixed focus area in the middle of the screen. | M |
| FR-RDR-02 | **Anchor letter:** one letter in each word is chosen automatically as the anchor (see §3.4.5 for the method) and drawn in the current theme's **accent color**. All other letters use the theme's text color. | M |
| FR-RDR-03 | The anchor letter always appears at the **same horizontal screen position**. The rest of the word is placed around it, so the eye never has to move. A monospaced or tabular layout is not required, but the alignment must be exact to the pixel. | M |
| FR-RDR-04 | Small fixed marks (for example, short lines above and below) point to the anchor position. They can be turned off in settings. | S |
| FR-RDR-05 | A thin progress bar shows the position in the book. The time left in the chapter and in the book, at the current WPM, can be shown or hidden. | M |
| FR-RDR-06 | When paused, the reader shows the **context**: the current phrase or paragraph as normal text, with the current word highlighted. | S |
| FR-RDR-07 | Font family (at least one serif, one sans-serif, and one font designed for dyslexic readers), font size and font weight can be set. | S |
| FR-RDR-08 | Words longer than the available width are shrunk to fit or split with a hyphen, and the anchor stays aligned. | M |
| FR-RDR-09 | The reader works in portrait and landscape and in full-screen mode, and stops the screen from sleeping while it plays (Screen Wake Lock API where supported). | S |

#### 3.4.2 Timing

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-RDR-10 | The base speed can be set from **100 to 1000 WPM** in steps of 10 (default 300). It can be changed during reading with the speed dial (FR-RDR-15) and keyboard shortcuts. | M |
| FR-RDR-11 | Each word stays on screen for a time based on the base speed, multiplied by: comma, semicolon or colon (×1.5), end of sentence (×2.0), end of paragraph (×2.5), long words (more than 8 characters: ×1.2 or more, increasing with length), and numbers or words with many symbols (×1.3). All multipliers are configurable. | M |
| FR-RDR-12 | Optional **ramp-up**: after play starts or resumes, the speed starts at about 60 % and rises to the target over the first few words (configurable, default on). | S |
| FR-RDR-13 | Timing uses `requestAnimationFrame`, or a timer that corrects for drift, so the average speed stays within ±2 % of the target over 1 minute. | M |
| FR-RDR-14 | Option to show 2 or 3 short words together. The anchor is computed on the whole group. | C |
| FR-RDR-15 | **Speed dial:** a round dial in the **bottom-right corner** of the reader sets the reading speed. The current WPM is shown in the middle of the dial, and an arc around its edge in the accent color shows where the speed sits between 100 and 1000. | M |
| FR-RDR-16 | The dial is turned by dragging around it: clockwise raises the speed and counter-clockwise lowers it, in steps of 10 WPM (about 10 WPM per 15° of turn). The new speed applies from the next word, without pausing, and is saved to the user's preferences (FR-PRG-06). On desktop, the mouse wheel over the dial also changes the speed. | M |
| FR-RDR-17 | The dial is always visible in the reader. While reading plays, it fades to low opacity so it doesn't distract, and returns to full opacity when touched or hovered. It is at least 56×56 px, sits clear of the edges and of the safe-area insets (notches, home indicator), and does not cover the word focus area. | M |
| FR-RDR-18 | Touches that start on the dial are used only by the dial. They never count as a tap (FR-RDR-22) or a hold (FR-RDR-20), even though the dial sits inside the right tap zone. | M |
| FR-RDR-19 | The dial works as an accessible slider (`role="slider"`, with the current, minimum and maximum WPM announced). When it has keyboard focus, arrow keys change the speed by 10 WPM and Page Up / Page Down by 50 WPM. | M |
| FR-RDR-19a | Optional short haptic tick (Vibration API) at every 50 WPM while turning the dial, where supported. | C |

#### 3.4.3 Touch and pointer controls

The reader screen is split into three tap zones: **left third**, **center third** and **right third**.

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-RDR-20 | **Press and hold** anywhere in the reading area **pauses** reading for as long as the finger (or mouse button) is held down. Releasing it **resumes** reading if the reader was playing before the press. The hold is detected after **≥ 200 ms** (configurable) and pausing happens as soon as it is detected. No word may be skipped. | M |
| FR-RDR-21 | **Tap left** moves back in two steps, like a music player's "previous" button: **(a)** if the reader is past the start of the current phrase, it jumps to the **first word of the current phrase**; **(b)** if the reader is already at the start of the current phrase (its first 2 words, configurable), it jumps to the **first word of the previous phrase**. So a quick double tap always reaches the previous phrase, even while playing. If the reader is at the very start of the book, nothing happens. | M |
| FR-RDR-22 | **Tap right** moves **forward one phrase**: to the first word of the next phrase. If the reader is in the last phrase, it moves to the end of the book. | M |
| FR-RDR-23 | After tapping left or right, the reader keeps the play/pause state it had before the tap. When paused, the context view (FR-RDR-06) updates to the new phrase. | M |
| FR-RDR-24 | **Tap center** switches between play and pause and shows or hides the control overlay (speed, chapter list, settings, back to library). | M |
| FR-RDR-25 | A tap is a press shorter than the hold threshold with less than ~10 px of movement. Presses that move further are ignored (no accidental jumps while scrolling or swiping). | M |
| FR-RDR-26 | Touch handling uses Pointer Events. It turns off the browser's default long-press actions in the reading area: text-selection callout, context menu, magnifier, and double-tap zoom (`touch-action`, `user-select: none`, `-webkit-touch-callout: none`). | M |
| FR-RDR-27 | Optional short haptic feedback (Vibration API) on phrase jumps, where supported. Off by default. | C |

#### 3.4.4 Keyboard and other navigation

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-RDR-30 | Keyboard shortcuts: `Space` play/pause; `←` / `→` same as tap left / tap right (FR-RDR-21, FR-RDR-22); `↑` / `↓` speed ±25 WPM; `Shift+←/→` back/forward one word (while paused); `Esc` close the reader or overlay. Holding `Space` down behaves like press-and-hold (FR-RDR-20). | M |
| FR-RDR-31 | The chapter list (table of contents) lets the user jump to any chapter. | M |
| FR-RDR-32 | A scrubber or slider lets the user jump to any point in the book. It shows the chapter name and % while dragging. | S |
| FR-RDR-33 | The user can step one word back or forward while paused. | S |

#### 3.4.5 Anchor letter selection

The anchor letter is chosen for every word by a fixed rule:

1. Leading and trailing punctuation (quotes, brackets, `,.;:!?…—`) is removed. The anchor is chosen from the letters that remain, but the punctuation is still displayed.
2. Let `n` be the number of letters left. The anchor's index (0-based) is:

   | Letters (`n`) | Anchor index |
   |---------------|--------------|
   | 1             | 0            |
   | 2–5           | 1            |
   | 6–9           | 2            |
   | 10–13         | 3            |
   | ≥ 14          | 4            |

3. If the word is only punctuation or symbols, the middle character is used.
4. Characters are counted as Unicode grapheme clusters (`Intl.Segmenter`), so accented letters, ligatures and emoji count as one character each.
5. The method sits behind a single function so it can be changed later (for example, for right-to-left scripts).

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-RDR-40 | The anchor letter is chosen by the rule above for every word, with no manual input. | M |
| FR-RDR-41 | The anchor color always comes from the active theme's accent color (see §3.6), so it stays readable in every theme. | M |
| FR-RDR-42 | The anchor can also be shown in bold (setting, default on). | C |

### 3.5 Progress and sync (PRG)

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-PRG-01 | Reading position is saved per user per book as a word index, together with the chapter and % for display. | M |
| FR-PRG-02 | Progress is saved to the server when reading pauses, when the user jumps by phrase, chapter or scrubber, when the reader closes, when the page is hidden or unloaded (`visibilitychange` / `pagehide`, using `sendBeacon` or `fetch keepalive`), and every 10 seconds while playing. | M |
| FR-PRG-03 | Opening a book continues from the start of the **phrase** that holds the saved word, so the reader always restarts at the start of a sentence. | M |
| FR-PRG-04 | Progress is the same on every device. When the server has a newer position than the device, the most recent update wins (by server time). | M |
| FR-PRG-05 | If the network is down, progress is stored on the device and sent once the connection returns. | S |
| FR-PRG-06 | The user's WPM and reader settings are saved to their account and apply on every device. | M |
| FR-PRG-07 | Users can add bookmarks at the current position and return to them. | C |
| FR-PRG-08 | Simple reading statistics: total time read, words read, average WPM per book. | C |

### 3.6 Themes and appearance (THM)

| ID | Requirement | Pri |
|----|-------------|-----|
| FR-THM-01 | The UI is modern and clean: plenty of white space, a consistent spacing scale, rounded surfaces, smooth transitions (respecting `prefers-reduced-motion`), and no clutter in the reader view. | M |
| FR-THM-02 | Users can choose **Day** (light) or **Night** (dark) mode, or **System**, which follows `prefers-color-scheme`. | M |
| FR-THM-03 | More themes are available, including themes suited to long reading. At least: | M |
|            | • **Day**: white or off-white background, near-black text. | |
|            | • **Night**: dark grey background, soft light-grey text (not pure white). | |
|            | • **OLED Black**: pure black background, for OLED screens and night reading. | |
|            | • **Sepia**: warm paper background, dark brown text. | |
|            | • **Paper / E-ink**: low-saturation grey-white, high contrast, very little color. | |
|            | • **Dusk**: dark warm background with amber text, to reduce blue light. | |
|            | • **High Contrast**: for accessibility (WCAG AAA). | |
| FR-THM-04 | Each theme defines at least these tokens: `background`, `surface`, `text`, `text-muted`, `accent`, `border`. The **accent** is used for the anchor letter and for interactive elements. | M |
| FR-THM-05 | Every theme passes WCAG AA contrast (≥ 4.5:1) for body text, and the anchor letter's accent color has ≥ 3:1 contrast against the background. | M |
| FR-THM-06 | Users can override the accent color with a color picker. The app warns if the chosen color fails the contrast rule. | S |
| FR-THM-07 | The theme is applied before the page first paints, so the screen never flashes the wrong theme on load. The theme choice is saved to the account. | M |
| FR-THM-08 | The reader can use a different theme from the rest of the app (for example, Night app UI with the Sepia reader). | C |

---

## 4. Non-functional requirements

### 4.1 Usability and accessibility

| ID | Requirement |
|----|-------------|
| NFR-UX-01 | Responsive layout from 320 px wide phones up to large desktop screens. The reader is mobile-first. |
| NFR-UX-02 | Touch targets are at least 44×44 px. |
| NFR-UX-03 | All screens except the RSVP playback itself meet WCAG 2.1 AA. Everything can be used by keyboard alone, and focus is always visible. |
| NFR-UX-04 | The interface is in English. All UI text is kept in resource files so it can be translated later. |
| NFR-UX-05 | The app can be installed as a PWA (manifest, icons, offline app shell). |

### 4.2 Performance

| ID | Requirement |
|----|-------------|
| NFR-PERF-01 | The reader starts showing words within 1.5 s of opening a processed book on a typical broadband connection. Book text is loaded in chunks (for example, by chapter) so the whole book is never needed up front. |
| NFR-PERF-02 | Word changes keep up with 1000 WPM (60 ms per word) on a mid-range phone without visible jank: no layout shift, and the anchor stays still. |
| NFR-PERF-03 | Processing a 500-page text PDF or a typical EPUB finishes in under 60 s on a 2-vCPU server. |
| NFR-PERF-04 | The server handles at least 50 users reading at the same time on a 2 vCPU / 2 GB RAM host. |

### 4.3 Security

| ID | Requirement |
|----|-------------|
| NFR-SEC-01 | Every API endpoint requires a signed-in user, except sign-in and the health check. |
| NFR-SEC-02 | Access is checked on the server for every request: a user can only reach their own books, files and progress. Admins can reach everything. Book IDs are random UUIDs that can't be guessed. |
| NFR-SEC-03 | Requests that change data are protected against CSRF (SameSite cookies plus a CSRF token or an `Origin` header check). |
| NFR-SEC-04 | Uploaded files are stored outside the web root, under server-generated names, and are never run. EPUB HTML is sanitized before any of it is shown (for example, in the context view). |
| NFR-SEC-05 | Security headers are set: CSP, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`. |
| NFR-SEC-06 | The app expects to run behind a reverse proxy that handles TLS. It must trust `X-Forwarded-*` headers only from configured proxies. The docs include an example Caddy or Traefik setup. |
| NFR-SEC-07 | Secrets (session secret, initial admin password) come only from environment variables or Docker secrets, never from the image. |
| NFR-SEC-08 | The container runs as a non-root user. |

### 4.4 Reliability and data

| ID | Requirement |
|----|-------------|
| NFR-REL-01 | All data that must last (database, uploaded files, extracted text, covers) is kept in Docker volumes and survives container restarts and image upgrades. |
| NFR-REL-02 | Database schema changes are applied automatically and safely when the app starts. |
| NFR-REL-03 | The docs explain how to back up and restore the data volume(s). |
| NFR-REL-04 | A `/healthz` endpoint reports whether the app and database are healthy, for the Docker `HEALTHCHECK`. |
| NFR-REL-05 | Logs are structured (JSON) and written to stdout/stderr. Passwords and session tokens never appear in logs. |

---

## 5. Data model (logical)

```
User
  id (UUID), username (unique), password_hash, role (user|admin),
  status (active|disabled), must_change_password (bool),
  storage_quota_bytes (nullable), created_at, last_login_at

Session
  id, user_id → User, created_at, last_seen_at, expires_at, user_agent, ip

UserPreferences
  user_id → User, theme, accent_override, reader_theme, font_family,
  font_size, wpm, punctuation_multipliers (json), ramp_up (bool),
  hold_threshold_ms, show_guides (bool), show_time_remaining (bool), ...

Book
  id (UUID), owner_id → User, title, author, language, format (pdf|epub),
  original_filename, file_path, file_size, cover_path,
  status (processing|ready|failed|no_text), error_message,
  word_count, created_at, updated_at

BookChapter
  id, book_id → Book, index, title, start_word_index, end_word_index

BookContent (stored as chunked files or rows)
  book_id → Book, chunk_index, tokens[] (word text, flags: phrase_start,
  paragraph_end, punctuation class), phrase index for each word

ReadingProgress
  user_id → User, book_id → Book, word_index, percent,
  updated_at (server time), finished (bool)

Bookmark (C)
  id, user_id, book_id, word_index, note, created_at

AuditLog (S)
  id, actor_id → User, action, target_type, target_id, details (json), created_at
```

The server computes the tokens and phrase boundaries once, during processing, so every device splits phrases the same way.

---

## 6. API (outline)

REST/JSON under `/api`. Every endpoint except `/api/auth/login` and `/healthz` requires a signed-in session.

| Method & path | Purpose |
|---------------|---------|
| `POST /api/auth/login` / `POST /api/auth/logout` | Sign in / sign out |
| `GET /api/me` / `PATCH /api/me/password` / `GET,PUT /api/me/preferences` | Current user, password, preferences |
| `GET /api/books` / `POST /api/books` (multipart) | List / upload books |
| `GET,PATCH,DELETE /api/books/{id}` | Book metadata / edit / delete |
| `GET /api/books/{id}/file` / `GET /api/books/{id}/cover` | Download original file / cover |
| `GET /api/books/{id}/toc` | Chapters |
| `GET /api/books/{id}/content?from={word}&count={n}` | Chunk of tokens |
| `GET,PUT /api/books/{id}/progress` | Get / save progress |
| `GET,POST /api/admin/users`, `PATCH,DELETE /api/admin/users/{id}` | User management |
| `POST /api/admin/users/{id}/reset-password` | Password reset |
| `GET,POST /api/admin/users/{id}/books`, `DELETE /api/admin/users/{id}/books/{bookId}` | Manage another user's library |
| `DELETE /api/admin/users/{id}/books/{bookId}/progress` | Reset a user's progress |
| `GET /api/admin/audit` | Audit log |
| `GET /healthz` | Health check |

---

## 7. Deployment (Docker)

### 7.1 Deliverables

| ID | Requirement |
|----|-------------|
| DEP-01 | A multi-stage `Dockerfile` that produces a small production image (build dependencies are not in the final stage), runs as a non-root user, and defines a `HEALTHCHECK`. |
| DEP-02 | A `docker-compose.yml` that starts the whole stack with `docker compose up -d`, with named volumes for data. |
| DEP-03 | Images for `linux/amd64` and `linux/arm64` (for example, so it runs on a Raspberry Pi or ARM VPS). |
| DEP-04 | A `.env.example` that documents every setting. |
| DEP-05 | A README covering installation, first sign-in, reverse proxy / HTTPS setup, upgrading, and backup and restore. |

### 7.2 Storage

- **Default:** SQLite database plus file storage in one volume (`/data`), so a single container is enough.
- **Optional:** PostgreSQL through `DATABASE_URL`, for larger installs. Compose includes an optional `postgres` service using a profile.
- Book files, covers and extracted content are stored under `/data/books/{bookId}/`.

### 7.3 Configuration (environment variables)

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8080` | HTTP port inside the container |
| `DATABASE_URL` | `sqlite:///data/app.db` | Database connection |
| `DATA_DIR` | `/data` | Storage root |
| `SESSION_SECRET` | *(required)* | Secret for signing sessions |
| `ADMIN_USERNAME` | `admin` | First admin, created on first start only if no admin exists |
| `ADMIN_PASSWORD` | *(required on first start)* | First admin password. The admin must change it at first sign-in. |
| `MAX_UPLOAD_MB` | `200` | Maximum upload size |
| `SESSION_TTL_DAYS` | `30` | Session lifetime with "Remember me" |
| `TRUSTED_PROXIES` | *(empty)* | Comma-separated CIDRs whose `X-Forwarded-*` headers are trusted |
| `LOG_LEVEL` | `info` | Log detail level |

---

## 8. Acceptance criteria (key scenarios)

1. **First start:** with `ADMIN_USERNAME` / `ADMIN_PASSWORD` set, `docker compose up -d` gives a working app. The admin can sign in, is made to change the password, and can create a user.
2. **No self-registration:** the sign-in page has no sign-up option, and no API endpoint lets someone create an account without being signed in.
3. **Library isolation:** user A cannot list, read, download or change user B's books, or their progress, through the UI or the API (the API returns 404/403).
4. **Admin library management:** an admin can upload a book into user B's library, delete one of B's books, and reset B's progress. Each action shows up in the audit log.
5. **Upload:** uploading a valid EPUB and a text PDF ends with status *Ready*, with title, author, cover and chapters. Uploading a scanned PDF ends with status *No text layer*.
6. **Anchor letter:** for the words `a`, `read`, `reading`, `comprehension`, `"Hello,"` the anchors are `a`, `e`, `a`, `p`, `e`. Each is drawn in the accent color, at the same pixel x-position.
7. **Hold to pause:** while playing, pressing and holding the screen for 300 ms pauses reading. Releasing resumes it from the same word, with no words skipped.
8. **Phrase navigation:** halfway through a sentence, one tap on the left third moves to the first word of that sentence, and a second tap moves to the first word of the previous sentence. A tap on the right third moves to the first word of the next phrase. The play/pause state does not change.
9. **Speed dial:** while reading plays, turning the bottom-right dial clockwise raises the WPM shown on the dial in steps of 10, and the words speed up from the next word without pausing. Touching or dragging the dial never pauses reading or jumps a phrase. After a reload, the reader opens at the new speed.
10. **Themes:** switching between Day, Night, Sepia, OLED Black and the other themes changes the whole UI and the reader at once, with no reload, and the anchor letter takes the new accent color. The choice is still there after signing in on another device.
11. **Progress:** a user reads on a phone, closes the tab, and opens the same book on a desktop. Reading continues from the start of the phrase where they stopped.
12. **Persistence:** after `docker compose down && docker compose up -d`, or after upgrading the image, all users, books and progress are still there.

---

## 9. Open questions

1. **Phrase granularity:** sentences (current definition) or shorter clauses? Should this be a user setting?
2. **Hold release:** should releasing the hold always resume, or should there be a setting to stay paused after release?
3. **Sharing:** should admins be able to put one book in several users' libraries without storing the file twice?
4. **OCR:** should OCR for scanned PDFs (for example, Tesseract) be planned for a later version?
