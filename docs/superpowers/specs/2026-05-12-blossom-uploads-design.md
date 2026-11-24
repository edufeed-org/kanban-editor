# Blossom Uploads & Attachments — Design

**Date:** 2026-05-12
**Status:** Approved (brainstorming)
**Next step:** writing-plans → implementation

## Summary

Replace the current data-URL placeholder in the paste pipeline with real
file uploads to a Nostr Blossom server. Logged-in users get persistent,
shareable URLs for images and PDFs attached to kanban cards; anonymous
users keep today's data-URL behavior unchanged.

This ships approach **A** from the brainstorming session: a thin
`src/lib/blossom/` protocol module fronted by `uploadFile()`, with the
existing paste handlers, a new drag-drop action, and a new attach button
as call sites.

## Goals

- Stop putting megabytes of base64 into localStorage and Nostr events.
- Honor the user's published Blossom server list (kind 10063 / BUD-03).
- Support image and PDF attachments per card (multiple allowed).
- Zero regression for anonymous use.
- Keep all Blossom protocol code in one module.

## Non-goals (v1)

- BUD-04 multi-server mirroring.
- BUD-02 delete (blobs stay on the server when chips are removed).
- Automatic upload retries / queue with backoff.
- Migrating existing data-URL cards to Blossom.
- Video/audio/arbitrary-file MIMEs.
- TipTap inline-image insertion (separate UX decision).

## Decisions (from brainstorming)

| Question | Decision |
|---|---|
| Content types in scope | Images + PDFs |
| Anonymous users | Keep data-URL fallback, no regression |
| Server selection | User's kind-10063 first, project default fallback |
| Mirroring | No (single server upload) |
| Entry points | Paste + drag-drop + attach button (no TipTap toolbar) |
| Card data shape | Keep `image` (thumbnail); add `attachments[]` |
| Upload timing | Eager on paste/drop, optimistic placeholder + spinner |

## Architecture

```
src/lib/
├── blossom/
│   ├── index.ts            ← public API: uploadFile, listUserServers
│   ├── auth.ts             ← BUD-01: build & sign kind-24242 events
│   ├── serverList.ts       ← BUD-03: fetch+cache kind-10063
│   ├── upload.ts           ← PUT /upload, SHA-256 hashing, retry-on-expired
│   ├── types.ts            ← Attachment, BlossomError
│   └── blossom.spec.ts     ← unit tests
├── paste/handlers/
│   ├── ImagePasteHandler.ts    ← upgraded: logged-in branch uses blossom
│   └── FilePasteHandler.ts     ← NEW: PDFs
├── actions/
│   └── dropzone.ts             ← NEW: Svelte action for cards & columns
├── components/
│   ├── AttachmentChip.svelte   ← NEW: single chip (image thumb or PDF icon)
│   ├── AttachmentList.svelte   ← NEW: chip row under card body
│   └── AttachButton.svelte     ← NEW: paperclip on card editor toolbar
└── classes/
    └── BoardModel.ts           ← extended: card.attachments[]
```

**Boundary discipline.** `blossom/` knows about Nostr events and HTTP;
nothing about Svelte, cards, or stores. The UI layer treats Blossom as
a black box behind `uploadFile`.

**Settings.** A "Default Blossom server" field in `SettingsPanel.svelte`
(Nostr tab) plus a read-only display of the detected user-server list.
No new top-level tab.

## Public API

```ts
// blossom/index.ts
export async function uploadFile(
  file: File,
  opts: { signer: NDKSigner; serverList?: string[] }
): Promise<Attachment>;

export async function listUserServers(
  ndk: NDK, pubkey: string
): Promise<string[]>;     // empty array if no kind-10063 found
```

## Data model

```ts
// blossom/types.ts
export type Attachment = {
  url: string;           // canonical https://<server>/<sha256>
  sha256: string;
  mimeType: string;
  size: number;
  name: string;          // original filename, best-effort
  uploadedAt: number;    // unix ms
};

export type BlossomError =
  | { kind: 'no-signer' }
  | { kind: 'auth-rejected' }
  | { kind: 'server-rejected'; status: number; reason?: string }
  | { kind: 'network'; cause: unknown }
  | { kind: 'too-large'; limit: number };
```

```ts
// classes/BoardModel.ts (additions only)
type Card = {
  // existing fields unchanged
  image?: string;             // kept — thumbnail slot
  attachments?: Attachment[]; // NEW — chip-row entries
};
```

**Rule for where uploads land:**
1. Every successful upload pushes an `Attachment` onto `card.attachments`.
2. If the upload is an image **and** `card.image` is empty, also set
   `card.image = url`.
3. Deleting an attachment whose URL matches `card.image` clears `card.image`.

This preserves the existing image-as-thumbnail UX and avoids any
migration of existing boards on Nostr.

## Store API

```ts
// added to boardStore
uploadAttachments(cardId: string, files: File[]): Promise<void>;
removeAttachment(cardId: string, sha256: string): void;
```

`uploadAttachments` is the single funnel for paste handlers, drop
action, and attach button. It owns the optimistic-placeholder dance and
calls `blossom.uploadFile`.

## Data flow — paste a screenshot (happy path)

1. User pastes image into a focused card. `PasteContainer` →
   `PasteHandler.handlePaste()`.
2. `ImagePasteHandler.canHandle()` matches. Branch on auth:
   - **Anonymous:** existing data-URL path. Done.
   - **Logged in:** synthesize a temp `Attachment` with a local blob URL
     (`URL.createObjectURL(file)`) and `sha256: 'pending-<uuid>'`. Return
     it in `cardUpdates`. Spawn the real upload in the background.
3. `boardStore.handleCardPaste()` appends the temp attachment → UI shows
   the file with a spinner overlay.
4. Background: `blossom.uploadFile(file, { signer })`:
   - Compute SHA-256 of file bytes.
   - Resolve server via `serverList.resolve(pubkey)` — session-cached;
     first call fetches kind-10063, falls back to
     `settings.blossomDefaultServer`.
   - Build BUD-01 auth event: kind 24242, `t=upload`,
     `x=<sha256>`, `expiration` ~5 min out, `size`. Sign via NDK signer.
   - `PUT <server>/upload` with header
     `Authorization: Nostr <base64(authEvent)>`, body = file bytes.
   - Parse response `{ url, sha256, size, type, uploaded }`.
5. Success: `boardStore.finalizeAttachment(cardId, tempSha256, real)`
   swaps temp for real, sets `card.image` if it was empty and the upload
   is an image, revokes the blob URL, triggers normal Nostr sync.
6. Failure: replace temp with an error chip ("Upload failed — retry"
   button); keep the blob URL alive so retry works.

Drag-drop and the attach button take the same path via
`boardStore.uploadAttachments(cardId, files)`.

## Validation & limits

- **MIME allowlist (v1):** `image/png`, `image/jpeg`, `image/gif`,
  `image/webp`, `image/svg+xml`, `application/pdf`. Anything else →
  toast "Unsupported file type" and abort.
- **Size cap:** 25 MB default, configurable via
  `settings.blossomMaxUploadSize`.
- **SHA-256 dedup:** before upload, if any existing attachment on the
  card has the same SHA-256, skip the upload and reuse the existing
  `Attachment`.

## Error handling

| Failure | Detection | UX |
|---|---|---|
| Signer rejects auth event | NDK signer throws/returns null | Toast: "Sign-in required to upload"; retry chip |
| Server returns 401/403 | response status | Toast: "Server rejected upload — check Blossom settings"; retry chip |
| Server returns 413 | response status | Toast: "File too large for this server"; drop placeholder |
| Server returns 5xx | response status | Toast: "Upload failed — retry"; retry chip |
| Network failure | fetch throws | Same as 5xx |
| Server-list fetch fails | NDK timeout | Silent fallback to project default; console-only |

**Expired auth events.** If the server returns 401 with reason
`expired`, `upload.ts` rebuilds and re-signs the auth event **once**
automatically. This protocol-level retry is invisible to the user.

**Retry policy.** No automatic retry/backoff in v1. The user clicks the
retry chip to try again.

**Concurrent uploads.** No queue, no parallelism cap; browsers cap
HTTP/1.1 origin connections at ~6, which is fine for v1.

## Edge cases

- **Multi-editor LWW.** `attachments[]` follows the same LWW rule the
  rest of the card uses. Concurrent attaches from two devices may lose
  one. Acceptable for v1; the same applies to text edits today. Future:
  switch to concat+dedupe by sha256 if it surfaces as a real complaint.
- **Logout mid-upload.** In-flight uploads complete using the held
  signer reference; new pastes after logout fall back to data URLs.
- **Existing data-URL cards.** No migration. `card.image` accepting data
  URLs is preserved.
- **SVG.** Allowed, but rendered only via `<img src=...>` to neutralize
  scripts. No inline SVG markup.
- **Delete.** Removing a chip does not delete the blob (BUD-02 out of
  scope). Confirmation dialog says: "The file stays available at its
  URL; only the link from this card is removed."

## Testing strategy

### Unit — `blossom/`

- `auth.spec.ts`: kind-24242 event well-formed (`t`, `x`, `size`,
  `expiration` tags); signer-throws → rejects with `auth-rejected`.
- `serverList.spec.ts`: parses `server` tags from kind-10063 in order;
  caches per pubkey; falls back when list empty or fetch fails.
- `upload.spec.ts`: happy path returns parsed `Attachment`; 401-expired
  triggers exactly one re-sign + retry; other 401 → `auth-rejected`;
  413 → `too-large`; 5xx → `server-rejected`; network throw →
  `network`; header `Authorization: Nostr <base64>` well-formed.

### Unit — handlers & store

- `ImagePasteHandler.spec.ts`: anonymous → data URL (unchanged);
  logged-in → calls `uploadFile`, emits placeholder.
- `FilePasteHandler.spec.ts`: accepts `application/pdf` only.
- `BoardModel.card-operations.spec.ts` (extend): `uploadAttachments`
  swaps placeholder; failure leaves error sentinel; image upload sets
  `card.image` only when empty; deleting matching attachment clears
  `card.image`; sha256 collision short-circuits to existing.

### Integration — drag-drop action

Vitest browser mode (`@vitest/browser` + `vitest-browser-svelte`):
- Mount card, synthesize drag-drop with a Blob → `onfiles` fires.
- Highlight class applied on `dragenter`, removed on `drop`/`dragleave`.

### E2E — Playwright

One golden-path scenario, against a real Blossom server started by
`scripts/test-e2e-with-ci-config.sh` (analogous to the relay setup):

1. Log in with fixture nsec.
2. Open a board, focus a card.
3. Paste a small PNG → placeholder appears, then a real https:// URL
   replaces it within timeout.
4. Drop a PDF → chip appears with filename.
5. Delete the chip → gone from the card; confirmation mentions URL
   stays alive.

E2E tests **golden path only**. Failure modes are unit-tested with
mocks.

### Manual verification before merge

- All four entry points (paste, drop image, drop PDF, attach button).
- NIP-07 extension signer **and** NIP-46 bunker signer.
- A user with no kind-10063 → fallback default used.
- Open a board with existing data-URL images → still renders.

## Open questions for implementation

None blocking. Implementation may decide:
- Exact session-cache TTL for `serverList` (suggestion: no TTL, cleared
  on logout).
- Whether the chip-delete confirmation is a `Dialog` or a `Drawer` on
  mobile (follow existing patterns).
- Icon choice for the PDF chip and the attach button (lucide-svelte has
  both `FileText` and `Paperclip`).
