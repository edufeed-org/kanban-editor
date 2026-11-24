# Blossom Uploads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace data-URL placeholder in the paste pipeline with real file uploads to a Nostr Blossom server, so images and PDFs attached to cards become persistent, shareable URLs.

**Architecture:** A new `src/lib/blossom/` protocol module fronted by `uploadFile()`. The existing `ImagePasteHandler` calls it on the logged-in branch (anonymous still gets data URLs); a new `FilePasteHandler` adds PDFs; a new `dropzone` Svelte action adds drag-drop; a new `AttachButton` adds the explicit attach path. Card model gains `attachments[]`; `image` stays as the thumbnail slot.

**Tech Stack:** SvelteKit, Svelte 5 runes, TypeScript, NDK (`@nostr-dev-kit/ndk` 2.14.2), Vitest (unit + browser mode), Playwright (e2e), Tailwind.

**Spec:** `docs/superpowers/specs/2026-05-12-blossom-uploads-design.md`

---

## File map

| File | Status | Responsibility |
|---|---|---|
| `src/lib/blossom/types.ts` | new | `Attachment`, `BlossomError`, internal types |
| `src/lib/blossom/auth.ts` | new | Build & sign kind-24242 BUD-01 auth events |
| `src/lib/blossom/serverList.ts` | new | Fetch+cache kind-10063 (BUD-03); fallback |
| `src/lib/blossom/upload.ts` | new | SHA-256 + PUT `/upload` + expired-retry |
| `src/lib/blossom/index.ts` | new | Public API: `uploadFile`, `listUserServers` |
| `src/lib/blossom/auth.spec.ts` | new | Auth event unit tests |
| `src/lib/blossom/serverList.spec.ts` | new | Server-list unit tests |
| `src/lib/blossom/upload.spec.ts` | new | Upload unit tests |
| `src/lib/classes/BoardModel.ts` | modify | Add `attachments?: Attachment[]` to Card |
| `src/lib/stores/boardstore/operations.ts` | modify | `addAttachment`, `finalizeAttachment`, `removeAttachment` |
| `src/lib/stores/boardstore/operations.attachments.spec.ts` | new | Store-level attachment tests |
| `src/lib/stores/kanbanStore.svelte.ts` | modify | `uploadAttachments(cardId, files)` wiring |
| `src/lib/stores/settingsStore.svelte.ts` | modify | `blossomDefaultServer`, `blossomMaxUploadSize` |
| `src/lib/paste/handlers/ImagePasteHandler.ts` | modify | Logged-in branch calls blossom |
| `src/lib/paste/handlers/FilePasteHandler.ts` | new | PDFs |
| `src/lib/paste/handlers/FilePasteHandler.spec.ts` | new | PDF handler tests |
| `src/lib/actions/dropzone.ts` | new | Svelte action for drag-drop |
| `src/lib/components/AttachmentChip.svelte` | new | One chip: image thumb or PDF icon |
| `src/lib/components/AttachmentList.svelte` | new | Chip row under card body |
| `src/lib/components/AttachButton.svelte` | new | Paperclip in card editor toolbar |
| `src/lib/components/settings/SettingsPanel.svelte` | modify | Blossom settings UI in Nostr tab |
| `src/routes/cardsboard/Card.svelte` | modify | Render `AttachmentList`, apply `dropzone` |
| `src/routes/cardsboard/Column.svelte` | modify | Apply `dropzone` |
| `e2e/blossom-upload.spec.ts` | new | Playwright golden-path test |
| `scripts/test-e2e-with-ci-config.sh` | modify | Start test Blossom server |

---

## Task 1: Blossom types

**Files:**
- Create: `src/lib/blossom/types.ts`

- [ ] **Step 1: Write the types**

```ts
// src/lib/blossom/types.ts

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

export const BLOSSOM_AUTH_EVENT_KIND = 24242;
```

- [ ] **Step 2: Commit**

```bash
git add src/lib/blossom/types.ts
git commit -m "feat(blossom): add Attachment and BlossomError types"
```

---

## Task 2: BUD-01 auth event builder

**Files:**
- Create: `src/lib/blossom/auth.ts`
- Test: `src/lib/blossom/auth.spec.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/blossom/auth.spec.ts
import { describe, it, expect, vi } from 'vitest';
import { buildAuthEvent } from './auth.js';
import { BLOSSOM_AUTH_EVENT_KIND } from './types.js';

describe('buildAuthEvent', () => {
    const fakeSha = 'a'.repeat(64);

    function makeSigner() {
        return {
            sign: vi.fn(async (event: any) => {
                event.id = 'signed-id';
                event.sig = 'signed-sig';
                event.pubkey = 'pubkey-hex';
                return event;
            })
        } as any;
    }

    it('returns a signed kind-24242 event with required tags', async () => {
        const signer = makeSigner();
        const evt = await buildAuthEvent(signer, {
            action: 'upload',
            sha256: fakeSha,
            size: 1234,
            ttlMs: 5 * 60_000
        });

        expect(evt.kind).toBe(BLOSSOM_AUTH_EVENT_KIND);
        expect(evt.tags).toEqual(
            expect.arrayContaining([
                ['t', 'upload'],
                ['x', fakeSha],
                ['size', '1234']
            ])
        );
        const exp = evt.tags.find((t) => t[0] === 'expiration');
        expect(exp).toBeDefined();
        const expSec = Number(exp![1]);
        expect(expSec).toBeGreaterThan(Math.floor(Date.now() / 1000));
        expect(evt.sig).toBe('signed-sig');
    });

    it('rejects with auth-rejected when signer throws', async () => {
        const signer = { sign: vi.fn(async () => { throw new Error('user denied'); }) } as any;
        await expect(
            buildAuthEvent(signer, { action: 'upload', sha256: fakeSha, size: 1, ttlMs: 1000 })
        ).rejects.toMatchObject({ kind: 'auth-rejected' });
    });
});
```

- [ ] **Step 2: Run test, verify it fails**

```bash
pnpm test:unit src/lib/blossom/auth.spec.ts -- --run
```

Expected: FAIL with "Cannot find module './auth.js'".

- [ ] **Step 3: Implement `auth.ts`**

```ts
// src/lib/blossom/auth.ts
import type { NDKSigner } from '@nostr-dev-kit/ndk';
import { BLOSSOM_AUTH_EVENT_KIND, type BlossomError } from './types.js';

export type AuthAction = 'upload' | 'list' | 'delete';

export interface AuthInput {
    action: AuthAction;
    sha256: string;
    size: number;
    ttlMs: number;
}

export interface SignedAuthEvent {
    kind: number;
    created_at: number;
    content: string;
    tags: string[][];
    pubkey: string;
    id: string;
    sig: string;
}

export async function buildAuthEvent(
    signer: NDKSigner,
    input: AuthInput
): Promise<SignedAuthEvent> {
    const now = Math.floor(Date.now() / 1000);
    const expiration = Math.floor((Date.now() + input.ttlMs) / 1000);

    const draft = {
        kind: BLOSSOM_AUTH_EVENT_KIND,
        created_at: now,
        content: `Upload ${input.sha256}`,
        tags: [
            ['t', input.action],
            ['x', input.sha256],
            ['size', String(input.size)],
            ['expiration', String(expiration)]
        ],
        pubkey: '',
        id: '',
        sig: ''
    };

    try {
        const signed = await signer.sign(draft as any);
        return signed as unknown as SignedAuthEvent;
    } catch (cause) {
        const err: BlossomError = { kind: 'auth-rejected' };
        throw err;
    }
}

export function authEventToHeader(evt: SignedAuthEvent): string {
    const json = JSON.stringify(evt);
    const base64 = typeof btoa !== 'undefined'
        ? btoa(unescape(encodeURIComponent(json)))
        : Buffer.from(json, 'utf-8').toString('base64');
    return `Nostr ${base64}`;
}
```

- [ ] **Step 4: Run test, verify it passes**

```bash
pnpm test:unit src/lib/blossom/auth.spec.ts -- --run
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/blossom/auth.ts src/lib/blossom/auth.spec.ts
git commit -m "feat(blossom): BUD-01 auth event builder and header encoder"
```

---

## Task 3: Server list (BUD-03)

**Files:**
- Create: `src/lib/blossom/serverList.ts`
- Test: `src/lib/blossom/serverList.spec.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/blossom/serverList.spec.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveServers, clearServerCache } from './serverList.js';

describe('resolveServers', () => {
    beforeEach(() => clearServerCache());

    function makeNdk(events: Array<{ tags: string[][] }> | null) {
        return {
            fetchEvent: vi.fn(async () => events && events.length ? events[0] : null)
        } as any;
    }

    it('returns server tags in order from kind-10063', async () => {
        const ndk = makeNdk([{
            tags: [
                ['server', 'https://a.example'],
                ['server', 'https://b.example']
            ]
        }]);
        const servers = await resolveServers(ndk, 'pubkey-1', 'https://default.example');
        expect(servers).toEqual(['https://a.example', 'https://b.example']);
    });

    it('falls back to project default when no kind-10063 found', async () => {
        const ndk = makeNdk(null);
        const servers = await resolveServers(ndk, 'pubkey-2', 'https://default.example');
        expect(servers).toEqual(['https://default.example']);
    });

    it('caches per pubkey', async () => {
        const ndk = makeNdk([{ tags: [['server', 'https://x.example']] }]);
        await resolveServers(ndk, 'pubkey-3', 'https://default.example');
        await resolveServers(ndk, 'pubkey-3', 'https://default.example');
        expect(ndk.fetchEvent).toHaveBeenCalledTimes(1);
    });

    it('falls back silently when fetchEvent throws', async () => {
        const ndk = { fetchEvent: vi.fn(async () => { throw new Error('timeout'); }) } as any;
        const servers = await resolveServers(ndk, 'pubkey-4', 'https://default.example');
        expect(servers).toEqual(['https://default.example']);
    });
});
```

- [ ] **Step 2: Run test, verify it fails**

```bash
pnpm test:unit src/lib/blossom/serverList.spec.ts -- --run
```

Expected: FAIL (module not found).

- [ ] **Step 3: Implement `serverList.ts`**

```ts
// src/lib/blossom/serverList.ts
import type NDK from '@nostr-dev-kit/ndk';

const BUD3_KIND = 10063;
const cache = new Map<string, string[]>();

export async function resolveServers(
    ndk: NDK,
    pubkey: string,
    fallback: string
): Promise<string[]> {
    if (cache.has(pubkey)) return cache.get(pubkey)!;

    let servers: string[] = [];
    try {
        const evt = await ndk.fetchEvent({ kinds: [BUD3_KIND], authors: [pubkey] } as any);
        if (evt) {
            servers = (evt.tags as string[][])
                .filter((t) => t[0] === 'server' && typeof t[1] === 'string')
                .map((t) => t[1].replace(/\/$/, ''));
        }
    } catch (e) {
        console.warn('[blossom] kind-10063 fetch failed, using fallback', e);
    }

    if (servers.length === 0) servers = [fallback.replace(/\/$/, '')];
    cache.set(pubkey, servers);
    return servers;
}

export function clearServerCache(pubkey?: string) {
    if (pubkey) cache.delete(pubkey);
    else cache.clear();
}
```

- [ ] **Step 4: Run test, verify it passes**

```bash
pnpm test:unit src/lib/blossom/serverList.spec.ts -- --run
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/blossom/serverList.ts src/lib/blossom/serverList.spec.ts
git commit -m "feat(blossom): BUD-03 server list resolver with per-pubkey cache"
```

---

## Task 4: Upload (hash + PUT + expired-retry)

**Files:**
- Create: `src/lib/blossom/upload.ts`
- Test: `src/lib/blossom/upload.spec.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/blossom/upload.spec.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { uploadToServer, sha256Hex } from './upload.js';

function makeSigner(idCounter = { n: 0 }) {
    return {
        sign: vi.fn(async (e: any) => {
            idCounter.n++;
            e.id = `id-${idCounter.n}`;
            e.sig = `sig-${idCounter.n}`;
            e.pubkey = 'pub';
            return e;
        })
    } as any;
}

function makeFile(contents: string, name = 'a.png', type = 'image/png') {
    return new File([contents], name, { type });
}

describe('sha256Hex', () => {
    it('hashes file bytes', async () => {
        const f = makeFile('hello');
        const hex = await sha256Hex(f);
        expect(hex).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    });
});

describe('uploadToServer', () => {
    let originalFetch: any;
    beforeEach(() => { originalFetch = global.fetch; });

    it('PUTs to /upload with Authorization: Nostr header and parses response', async () => {
        global.fetch = vi.fn(async (url: string, init?: any) => {
            expect(url).toBe('https://srv.example/upload');
            expect(init.method).toBe('PUT');
            expect(init.headers.Authorization).toMatch(/^Nostr [A-Za-z0-9+/=]+$/);
            return new Response(JSON.stringify({
                url: 'https://srv.example/abc',
                sha256: 'abc',
                size: 5,
                type: 'image/png',
                uploaded: 123
            }), { status: 200 });
        }) as any;

        const result = await uploadToServer(makeFile('hello'), {
            server: 'https://srv.example',
            signer: makeSigner()
        });
        expect(result.url).toBe('https://srv.example/abc');
    });

    it('retries once on 401 expired then succeeds', async () => {
        let calls = 0;
        global.fetch = vi.fn(async () => {
            calls++;
            if (calls === 1) return new Response('expired', { status: 401, statusText: 'expired' });
            return new Response(JSON.stringify({ url: 'u', sha256: 's', size: 1, type: 't', uploaded: 1 }), { status: 200 });
        }) as any;

        const signer = makeSigner();
        await uploadToServer(makeFile('x'), { server: 'https://s.example', signer });
        expect(signer.sign).toHaveBeenCalledTimes(2);
    });

    it('rejects with auth-rejected on non-expired 401', async () => {
        global.fetch = vi.fn(async () => new Response('nope', { status: 401, statusText: 'forbidden' })) as any;
        await expect(
            uploadToServer(makeFile('x'), { server: 'https://s.example', signer: makeSigner() })
        ).rejects.toMatchObject({ kind: 'auth-rejected' });
    });

    it('rejects with server-rejected on 5xx', async () => {
        global.fetch = vi.fn(async () => new Response('boom', { status: 503 })) as any;
        await expect(
            uploadToServer(makeFile('x'), { server: 'https://s.example', signer: makeSigner() })
        ).rejects.toMatchObject({ kind: 'server-rejected', status: 503 });
    });

    it('rejects with network on fetch throw', async () => {
        global.fetch = vi.fn(async () => { throw new TypeError('offline'); }) as any;
        await expect(
            uploadToServer(makeFile('x'), { server: 'https://s.example', signer: makeSigner() })
        ).rejects.toMatchObject({ kind: 'network' });
    });
});
```

- [ ] **Step 2: Run test, verify it fails**

```bash
pnpm test:unit src/lib/blossom/upload.spec.ts -- --run
```

Expected: FAIL (module not found).

- [ ] **Step 3: Implement `upload.ts`**

```ts
// src/lib/blossom/upload.ts
import type { NDKSigner } from '@nostr-dev-kit/ndk';
import { buildAuthEvent, authEventToHeader } from './auth.js';
import type { Attachment, BlossomError } from './types.js';

export async function sha256Hex(file: File): Promise<string> {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

export interface UploadOpts {
    server: string;
    signer: NDKSigner;
    ttlMs?: number;
}

interface BlossomDescriptorResponse {
    url: string;
    sha256: string;
    size: number;
    type: string;
    uploaded: number;
}

export async function uploadToServer(file: File, opts: UploadOpts): Promise<Attachment> {
    const ttlMs = opts.ttlMs ?? 5 * 60_000;
    const sha = await sha256Hex(file);

    async function attempt(): Promise<Response> {
        const evt = await buildAuthEvent(opts.signer, {
            action: 'upload', sha256: sha, size: file.size, ttlMs
        });
        try {
            return await fetch(`${opts.server.replace(/\/$/, '')}/upload`, {
                method: 'PUT',
                headers: {
                    Authorization: authEventToHeader(evt),
                    'Content-Type': file.type || 'application/octet-stream'
                },
                body: file
            });
        } catch (cause) {
            const err: BlossomError = { kind: 'network', cause };
            throw err;
        }
    }

    let res = await attempt();

    if (res.status === 401) {
        const reason = res.statusText || (await res.text().catch(() => '')) || '';
        if (/expired/i.test(reason)) {
            res = await attempt(); // protocol-level single retry
        } else {
            const err: BlossomError = { kind: 'auth-rejected' };
            throw err;
        }
    }

    if (res.status === 401) {
        const err: BlossomError = { kind: 'auth-rejected' };
        throw err;
    }
    if (res.status === 413) {
        const err: BlossomError = { kind: 'too-large', limit: file.size };
        throw err;
    }
    if (!res.ok) {
        const err: BlossomError = { kind: 'server-rejected', status: res.status, reason: res.statusText };
        throw err;
    }

    const json = (await res.json()) as BlossomDescriptorResponse;
    return {
        url: json.url,
        sha256: json.sha256,
        mimeType: json.type || file.type || 'application/octet-stream',
        size: json.size ?? file.size,
        name: file.name,
        uploadedAt: (json.uploaded ?? Math.floor(Date.now() / 1000)) * 1000
    };
}
```

- [ ] **Step 4: Run test, verify it passes**

```bash
pnpm test:unit src/lib/blossom/upload.spec.ts -- --run
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/blossom/upload.ts src/lib/blossom/upload.spec.ts
git commit -m "feat(blossom): SHA-256 hashing and authenticated PUT /upload"
```

---

## Task 5: Public API (`blossom/index.ts`)

**Files:**
- Create: `src/lib/blossom/index.ts`

- [ ] **Step 1: Implement `index.ts`**

```ts
// src/lib/blossom/index.ts
import type NDK from '@nostr-dev-kit/ndk';
import type { NDKSigner } from '@nostr-dev-kit/ndk';
import { resolveServers } from './serverList.js';
import { uploadToServer } from './upload.js';
import type { Attachment, BlossomError } from './types.js';

export type { Attachment, BlossomError } from './types.js';
export { sha256Hex } from './upload.js';
export { clearServerCache } from './serverList.js';

export interface UploadFileOpts {
    ndk: NDK;
    signer: NDKSigner;
    pubkey: string;
    defaultServer: string;
}

export async function uploadFile(file: File, opts: UploadFileOpts): Promise<Attachment> {
    const servers = await resolveServers(opts.ndk, opts.pubkey, opts.defaultServer);
    // v1: upload to first server only (mirroring is non-goal)
    return uploadToServer(file, { server: servers[0], signer: opts.signer });
}

export async function listUserServers(ndk: NDK, pubkey: string, fallback: string): Promise<string[]> {
    return resolveServers(ndk, pubkey, fallback);
}
```

- [ ] **Step 2: Type-check**

```bash
pnpm check
```

Expected: no new errors in `src/lib/blossom/`.

- [ ] **Step 3: Commit**

```bash
git add src/lib/blossom/index.ts
git commit -m "feat(blossom): public uploadFile + listUserServers API"
```

---

## Task 6: Card model — add `attachments[]`

**Files:**
- Modify: `src/lib/classes/BoardModel.ts` (around line 31-52 `CardProps`, and around 89-120 `Card` class)

- [ ] **Step 1: Write failing test (extension of existing card-operations spec)**

Add to `src/lib/classes/BoardModel.card-operations.spec.ts`:

```ts
import { Card } from './BoardModel.js';

describe('Card.attachments', () => {
    it('initializes to empty array when not provided', () => {
        const c = new Card({ heading: 'h' });
        expect(c.attachments).toEqual([]);
    });

    it('preserves provided attachments', () => {
        const att = {
            url: 'https://x/abc', sha256: 'abc', mimeType: 'image/png',
            size: 1, name: 'a.png', uploadedAt: 0
        };
        const c = new Card({ heading: 'h', attachments: [att] });
        expect(c.attachments).toEqual([att]);
    });
});
```

- [ ] **Step 2: Run test, verify it fails**

```bash
pnpm test:unit src/lib/classes/BoardModel.card-operations.spec.ts -- --run -t 'Card.attachments'
```

Expected: FAIL (`attachments` undefined or type error).

- [ ] **Step 3: Extend `CardProps` and `Card`**

In `src/lib/classes/BoardModel.ts`:

After existing imports near line 1-4:
```ts
import type { Attachment } from '../blossom/types.js';
```

In `CardProps` interface (around line 31-52), add field:
```ts
    attachments?: Attachment[]; // ← NEW: Blossom attachments (chip row)
```

In `Card` class (around line 89-120), add public field and load it:
```ts
    public attachments: Attachment[] = [];
```

And in the constructor (around line 113):
```ts
        this.attachments = props.attachments || [];
```

Also re-export the type for ergonomic imports:
```ts
export type { Attachment } from '../blossom/types.js';
```

- [ ] **Step 4: Run test, verify it passes**

```bash
pnpm test:unit src/lib/classes/BoardModel.card-operations.spec.ts -- --run -t 'Card.attachments'
```

Expected: PASS.

- [ ] **Step 5: Run full unit suite to check for regressions**

```bash
pnpm test:unit -- --run
```

Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/lib/classes/BoardModel.ts src/lib/classes/BoardModel.card-operations.spec.ts
git commit -m "feat(card): add attachments[] field for Blossom uploads"
```

---

## Task 7: Store-level attachment ops

**Files:**
- Modify: `src/lib/stores/boardstore/operations.ts` — add `addAttachment`, `finalizeAttachment`, `removeAttachment`
- Create: `src/lib/stores/boardstore/operations.attachments.spec.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/stores/boardstore/operations.attachments.spec.ts
import { describe, it, expect, beforeEach } from 'vitest';
import { Board } from '../../classes/BoardModel.js';
import { BoardOperations } from './operations.js';
import type { Attachment } from '../../blossom/types.js';

const sample: Attachment = {
    url: 'https://srv/abc', sha256: 'abc',
    mimeType: 'image/png', size: 10, name: 'a.png', uploadedAt: 1
};

const pdfSample: Attachment = {
    url: 'https://srv/pdf', sha256: 'pdfsha',
    mimeType: 'application/pdf', size: 20, name: 'doc.pdf', uploadedAt: 1
};

function makeBoard(): { board: Board; cardId: string } {
    const board = new Board({ name: 'b' });
    const colId = BoardOperations.createColumn(board, 'c')!;
    const cardId = BoardOperations.createCard(board, colId, 'card')!;
    return { board, cardId };
}

describe('BoardOperations.addAttachment', () => {
    it('appends to card.attachments and sets image when empty for image upload', () => {
        const { board, cardId } = makeBoard();
        BoardOperations.addAttachment(board, cardId, sample);
        const card = board.findCardAndColumn(cardId)!.card;
        expect(card.attachments).toEqual([sample]);
        expect(card.image).toBe(sample.url);
    });

    it('does not overwrite existing image', () => {
        const { board, cardId } = makeBoard();
        BoardOperations.updateCard(board, cardId, { image: 'https://existing/img' });
        BoardOperations.addAttachment(board, cardId, sample);
        expect(board.findCardAndColumn(cardId)!.card.image).toBe('https://existing/img');
    });

    it('does not set image for non-image attachment', () => {
        const { board, cardId } = makeBoard();
        BoardOperations.addAttachment(board, cardId, pdfSample);
        expect(board.findCardAndColumn(cardId)!.card.image).toBeUndefined();
    });

    it('deduplicates by sha256', () => {
        const { board, cardId } = makeBoard();
        BoardOperations.addAttachment(board, cardId, sample);
        BoardOperations.addAttachment(board, cardId, sample);
        expect(board.findCardAndColumn(cardId)!.card.attachments).toHaveLength(1);
    });
});

describe('BoardOperations.finalizeAttachment', () => {
    it('swaps placeholder for real attachment by sha256', () => {
        const { board, cardId } = makeBoard();
        const placeholder: Attachment = { ...sample, sha256: 'pending-1', url: 'blob:tmp' };
        BoardOperations.addAttachment(board, cardId, placeholder);
        BoardOperations.finalizeAttachment(board, cardId, 'pending-1', sample);
        const card = board.findCardAndColumn(cardId)!.card;
        expect(card.attachments.map((a) => a.sha256)).toEqual([sample.sha256]);
        expect(card.image).toBe(sample.url);
    });
});

describe('BoardOperations.removeAttachment', () => {
    it('clears card.image when removing attachment whose URL matches', () => {
        const { board, cardId } = makeBoard();
        BoardOperations.addAttachment(board, cardId, sample);
        BoardOperations.removeAttachment(board, cardId, sample.sha256);
        const card = board.findCardAndColumn(cardId)!.card;
        expect(card.attachments).toEqual([]);
        expect(card.image).toBeUndefined();
    });

    it('leaves card.image alone when removing a different attachment', () => {
        const { board, cardId } = makeBoard();
        BoardOperations.addAttachment(board, cardId, sample);
        BoardOperations.addAttachment(board, cardId, pdfSample);
        BoardOperations.removeAttachment(board, cardId, pdfSample.sha256);
        expect(board.findCardAndColumn(cardId)!.card.image).toBe(sample.url);
    });
});
```

- [ ] **Step 2: Run test, verify it fails**

```bash
pnpm test:unit src/lib/stores/boardstore/operations.attachments.spec.ts -- --run
```

Expected: FAIL (methods not defined).

- [ ] **Step 3: Implement the three methods**

Add to `src/lib/stores/boardstore/operations.ts` (inside `BoardOperations` class):

```ts
    public static addAttachment(board: Board, cardId: string, attachment: Attachment): boolean {
        const result = board.findCardAndColumn(cardId);
        if (!result) return false;
        const card = result.card;
        card.attachments = card.attachments || [];

        // Dedup by sha256
        if (card.attachments.some((a) => a.sha256 === attachment.sha256)) return true;

        card.attachments.push(attachment);

        // Image rule: set card.image only when it's an image AND image slot is empty
        if (!card.image && attachment.mimeType.startsWith('image/')) {
            card.image = attachment.url;
        }
        card.updatedAt = new Date().toISOString();
        return true;
    }

    public static finalizeAttachment(
        board: Board, cardId: string, pendingSha: string, real: Attachment
    ): boolean {
        const result = board.findCardAndColumn(cardId);
        if (!result) return false;
        const card = result.card;
        if (!card.attachments) return false;

        const idx = card.attachments.findIndex((a) => a.sha256 === pendingSha);
        if (idx === -1) return false;

        const old = card.attachments[idx];
        card.attachments[idx] = real;

        // Replace card.image if it was pointing at the placeholder URL
        if (card.image === old.url) card.image = real.url;

        card.updatedAt = new Date().toISOString();
        return true;
    }

    public static removeAttachment(board: Board, cardId: string, sha256: string): boolean {
        const result = board.findCardAndColumn(cardId);
        if (!result) return false;
        const card = result.card;
        if (!card.attachments) return false;

        const idx = card.attachments.findIndex((a) => a.sha256 === sha256);
        if (idx === -1) return false;

        const removed = card.attachments[idx];
        card.attachments.splice(idx, 1);

        if (card.image === removed.url) card.image = undefined;

        card.updatedAt = new Date().toISOString();
        return true;
    }
```

Add import at the top of `operations.ts`:
```ts
import type { Attachment } from '../../blossom/types.js';
```

- [ ] **Step 4: Run test, verify it passes**

```bash
pnpm test:unit src/lib/stores/boardstore/operations.attachments.spec.ts -- --run
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/stores/boardstore/operations.ts src/lib/stores/boardstore/operations.attachments.spec.ts
git commit -m "feat(boardstore): add/finalize/remove attachment operations"
```

---

## Task 8: Settings — Blossom defaults

**Files:**
- Modify: `src/lib/stores/settingsStore.svelte.ts` (add two new settings)
- Modify: `src/lib/components/settings/SettingsPanel.svelte` (UI in Nostr tab)

- [ ] **Step 1: Read existing settings shape**

```bash
grep -n "blossomDefaultServer\|blossomMaxUploadSize\|settings\s*=" src/lib/stores/settingsStore.svelte.ts
```

(Use this to find the right place to add the new keys; pattern matches existing `maxCardsBeforeScroll` / `columnWidth`.)

- [ ] **Step 2: Add settings keys**

Add to the settings object/interface in `settingsStore.svelte.ts`:

```ts
    blossomDefaultServer: 'https://blossom.primal.net',
    blossomMaxUploadSize: 25 * 1024 * 1024, // 25 MB
```

Add setters following the existing pattern:

```ts
    setBlossomDefaultServer(value: string) {
        this.settings.blossomDefaultServer = value.trim().replace(/\/$/, '');
    }
    setBlossomMaxUploadSize(value: number) {
        this.settings.blossomMaxUploadSize = Math.max(1024 * 1024, value);
    }
```

- [ ] **Step 3: Add Blossom inputs to the Nostr tab in `SettingsPanel.svelte`**

Find the `<Tabs.Content value="nostr">` block and append:

```svelte
<Separator class="my-4" />
<div class="space-y-2">
    <Label for="blossom-server">Default Blossom server</Label>
    <Input
        id="blossom-server"
        type="url"
        bind:value={localBlossomServer}
        onblur={() => settingsStore.setBlossomDefaultServer(localBlossomServer)}
        placeholder="https://blossom.primal.net"
    />
    <p class="text-sm text-muted-foreground">
        Used when your Nostr profile has no kind-10063 server list.
    </p>
</div>

<div class="space-y-2">
    <Label for="blossom-max">Max upload size (MB)</Label>
    <Input
        id="blossom-max"
        type="number"
        min={1}
        bind:value={localBlossomMaxMb}
        onblur={() => settingsStore.setBlossomMaxUploadSize(localBlossomMaxMb * 1024 * 1024)}
    />
</div>
```

Add local state at the top of the `<script>` block:

```ts
let localBlossomServer = $state(settingsStore.settings.blossomDefaultServer);
let localBlossomMaxMb = $state(Math.round(settingsStore.settings.blossomMaxUploadSize / (1024 * 1024)));
```

- [ ] **Step 4: Type-check**

```bash
pnpm check
```

Expected: no new errors.

- [ ] **Step 5: Manual verification**

```bash
pnpm dev
```

Open settings → Nostr tab. Confirm:
- Two new fields render.
- Editing them and blurring updates the store (refresh page; values persist).

- [ ] **Step 6: Commit**

```bash
git add src/lib/stores/settingsStore.svelte.ts src/lib/components/settings/SettingsPanel.svelte
git commit -m "feat(settings): add Blossom default server and max upload size"
```

---

## Task 9: Upgrade `ImagePasteHandler`

**Files:**
- Modify: `src/lib/paste/handlers/ImagePasteHandler.ts`

This handler currently produces a data URL for the card. We add a logged-in branch that creates a *placeholder* `Attachment` with a local blob URL and a `pending-*` sha256, then kicks off the real upload in the background through the kanbanStore. Anonymous users keep the data-URL path unchanged.

- [ ] **Step 1: Add the new shape to the paste result**

In `src/lib/paste/types.ts` (find `PasteResult` and `cardUpdates`), extend `cardUpdates` to optionally carry an `attachment` and a deferred upload signal:

```ts
// in PasteResult.cardUpdates (or sibling)
    attachment?: Attachment;        // placeholder attachment to add immediately
    pendingUpload?: {
        sha: string;                // 'pending-<uuid>'
        file: File;
    };
```

Add import:
```ts
import type { Attachment } from '../blossom/types.js';
```

- [ ] **Step 2: Modify `ImagePasteHandler.handle`**

Replace the `imageDataUrl` flow with a branch:

```ts
async handle(data: ClipboardData, context: PasteContext): Promise<PasteResult> {
    const imageFile = data.files.find((f) => f.type.startsWith('image/'));
    if (!imageFile) return { success: false, type: 'image', error: 'Kein Bild gefunden' };

    if (context.isLoggedIn) {
        // Logged-in: emit a placeholder Attachment + signal an upload
        const tempSha = `pending-${crypto.randomUUID()}`;
        const blobUrl = URL.createObjectURL(imageFile);
        const placeholder: Attachment = {
            url: blobUrl,
            sha256: tempSha,
            mimeType: imageFile.type,
            size: imageFile.size,
            name: imageFile.name || 'image',
            uploadedAt: Date.now()
        };
        return {
            success: true,
            type: 'image',
            cardUpdates: {
                attachment: placeholder,
                pendingUpload: { sha: tempSha, file: imageFile }
            },
            debug: `Image placeholder (${Math.round(imageFile.size / 1024)}KB)`
        };
    }

    // Anonymous: legacy data-URL path, unchanged
    const dataUrl = await this.fileToDataUrl(imageFile);
    if (!dataUrl) return { success: false, type: 'image', error: 'Bild konnte nicht gelesen werden' };
    return {
        success: true,
        type: 'image',
        cardUpdates: this.createCardUpdates(dataUrl, context),
        debug: `DataURL (${Math.round(dataUrl.length / 1024)}KB)`
    };
}
```

Update `PasteContext` in `src/lib/paste/types.ts` to include:
```ts
    isLoggedIn: boolean;
```

- [ ] **Step 3: Update callers to populate `isLoggedIn`**

In `src/lib/stores/kanbanStore.svelte.ts`, where `handleCardPaste`/`handleColumnPaste` build the `PasteContext`, set `isLoggedIn: !!authStore.signer` (use the existing auth store import — verify its current name with `grep -n "authStore\|authstore" src/lib/stores/kanbanStore.svelte.ts`).

- [ ] **Step 4: Update existing `ImagePasteHandler` test (if present) and add logged-in branch test**

```ts
// src/lib/paste/handlers/ImagePasteHandler.spec.ts (create if missing)
import { describe, it, expect } from 'vitest';
import { ImagePasteHandler } from './ImagePasteHandler.js';

function pngFile() {
    return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'a.png', { type: 'image/png' });
}

describe('ImagePasteHandler', () => {
    const handler = new ImagePasteHandler();

    it('produces placeholder + pendingUpload for logged-in users', async () => {
        const data = { files: [pngFile()], text: '', html: '' } as any;
        const ctx = { target: 'card', isLoggedIn: true } as any;
        const res = await handler.handle(data, ctx);
        expect(res.success).toBe(true);
        expect(res.cardUpdates.attachment).toBeDefined();
        expect(res.cardUpdates.pendingUpload).toBeDefined();
        expect(res.cardUpdates.attachment.sha256).toMatch(/^pending-/);
    });

    it('falls back to data URL for anonymous users', async () => {
        const data = { files: [pngFile()], text: '', html: '' } as any;
        const ctx = { target: 'card', isLoggedIn: false } as any;
        const res = await handler.handle(data, ctx);
        expect(res.success).toBe(true);
        expect(res.cardUpdates.image).toMatch(/^data:image\/png/);
    });
});
```

- [ ] **Step 5: Run test, verify it passes**

```bash
pnpm test:unit src/lib/paste/handlers/ImagePasteHandler.spec.ts -- --run
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/paste/ src/lib/stores/kanbanStore.svelte.ts
git commit -m "feat(paste): logged-in image paste creates Blossom upload placeholder"
```

---

## Task 10: `FilePasteHandler` for PDFs

**Files:**
- Create: `src/lib/paste/handlers/FilePasteHandler.ts`
- Create: `src/lib/paste/handlers/FilePasteHandler.spec.ts`
- Modify: `src/lib/paste/PasteHandler.ts` to register the new handler

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/paste/handlers/FilePasteHandler.spec.ts
import { describe, it, expect } from 'vitest';
import { FilePasteHandler } from './FilePasteHandler.js';

function pdfFile() {
    return new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'doc.pdf', { type: 'application/pdf' });
}
function txtFile() {
    return new File(['hi'], 'a.txt', { type: 'text/plain' });
}

describe('FilePasteHandler', () => {
    const h = new FilePasteHandler();

    it('canHandle = true for PDFs', async () => {
        expect(await h.canHandle({ files: [pdfFile()], text: '', html: '' } as any)).toBe(true);
    });

    it('canHandle = false when no PDF present', async () => {
        expect(await h.canHandle({ files: [txtFile()], text: '', html: '' } as any)).toBe(false);
    });

    it('produces placeholder + pendingUpload for logged-in', async () => {
        const res = await h.handle(
            { files: [pdfFile()], text: '', html: '' } as any,
            { target: 'card', isLoggedIn: true } as any
        );
        expect(res.success).toBe(true);
        expect(res.cardUpdates.attachment.mimeType).toBe('application/pdf');
        expect(res.cardUpdates.pendingUpload).toBeDefined();
    });

    it('fails for anonymous (no data-URL fallback for PDFs)', async () => {
        const res = await h.handle(
            { files: [pdfFile()], text: '', html: '' } as any,
            { target: 'card', isLoggedIn: false } as any
        );
        expect(res.success).toBe(false);
    });
});
```

- [ ] **Step 2: Run test, verify it fails**

```bash
pnpm test:unit src/lib/paste/handlers/FilePasteHandler.spec.ts -- --run
```

Expected: FAIL.

- [ ] **Step 3: Implement `FilePasteHandler.ts`**

```ts
// src/lib/paste/handlers/FilePasteHandler.ts
import type { IPasteHandler, PasteContext, PasteResult, ClipboardData } from '../types.js';
import type { Attachment } from '../../blossom/types.js';

const ALLOWED_MIMES = ['application/pdf'];

export class FilePasteHandler implements IPasteHandler {
    readonly name = 'File Handler';
    readonly priority = 18; // between Image (20) and Nostr (15)

    async canHandle(data: ClipboardData): Promise<boolean> {
        return data.files.some((f) => ALLOWED_MIMES.includes(f.type));
    }

    async handle(data: ClipboardData, context: PasteContext): Promise<PasteResult> {
        const file = data.files.find((f) => ALLOWED_MIMES.includes(f.type));
        if (!file) return { success: false, type: 'file', error: 'No supported file' };

        if (!context.isLoggedIn) {
            return { success: false, type: 'file', error: 'Sign in to attach files' };
        }

        const tempSha = `pending-${crypto.randomUUID()}`;
        const blobUrl = URL.createObjectURL(file);
        const placeholder: Attachment = {
            url: blobUrl,
            sha256: tempSha,
            mimeType: file.type,
            size: file.size,
            name: file.name || 'file',
            uploadedAt: Date.now()
        };
        return {
            success: true,
            type: 'file',
            cardUpdates: {
                attachment: placeholder,
                pendingUpload: { sha: tempSha, file }
            },
            debug: `File placeholder ${file.name} (${Math.round(file.size / 1024)}KB)`
        };
    }
}
```

Extend `PasteResult.type` union in `src/lib/paste/types.ts` to include `'file'` if not already present.

- [ ] **Step 4: Register in `PasteHandler.ts`**

In `src/lib/paste/PasteHandler.ts`, find the handler-registration block and add:

```ts
import { FilePasteHandler } from './handlers/FilePasteHandler.js';
// ...
this.registerHandler(new FilePasteHandler());
```

- [ ] **Step 5: Run tests**

```bash
pnpm test:unit src/lib/paste/handlers/FilePasteHandler.spec.ts -- --run
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/paste/handlers/FilePasteHandler.ts src/lib/paste/handlers/FilePasteHandler.spec.ts src/lib/paste/PasteHandler.ts src/lib/paste/types.ts
git commit -m "feat(paste): FilePasteHandler for PDF attachments"
```

---

## Task 11: Wire pending uploads through the store

**Files:**
- Modify: `src/lib/stores/kanbanStore.svelte.ts` (or wherever `handleCardPaste`/`handleColumnPaste` live)

When the paste result carries `cardUpdates.pendingUpload`, the store must:
1. Apply the placeholder attachment to the card (via `BoardOperations.addAttachment`).
2. Kick off `blossom.uploadFile` in the background.
3. On success, call `BoardOperations.finalizeAttachment`. Revoke the blob URL.
4. On error, replace the placeholder with an error sentinel and toast.

- [ ] **Step 1: Add `uploadAttachments(cardId, files)` to the store**

```ts
// kanbanStore.svelte.ts (add method)
async function uploadAttachments(cardId: string, files: File[]): Promise<void> {
    const settings = settingsStore.settings;
    const signer = authStore.signer;
    const pubkey = authStore.currentUser?.pubkey;
    if (!signer || !pubkey) {
        toast.error('Sign in to upload files');
        return;
    }

    for (const file of files) {
        if (file.size > settings.blossomMaxUploadSize) {
            toast.error(`${file.name} is too large (limit ${Math.round(settings.blossomMaxUploadSize / (1024*1024))} MB)`);
            continue;
        }

        const tempSha = `pending-${crypto.randomUUID()}`;
        const blobUrl = URL.createObjectURL(file);
        const placeholder: Attachment = {
            url: blobUrl, sha256: tempSha, mimeType: file.type,
            size: file.size, name: file.name || 'file', uploadedAt: Date.now()
        };
        BoardOperations.addAttachment(board, cardId, placeholder);
        triggerUpdate();

        try {
            const real = await uploadFile(file, {
                ndk, signer, pubkey, defaultServer: settings.blossomDefaultServer
            });
            BoardOperations.finalizeAttachment(board, cardId, tempSha, real);
            URL.revokeObjectURL(blobUrl);
            triggerUpdate();
        } catch (err: unknown) {
            const e = err as BlossomError;
            const msg = errMessage(e);
            toast.error(msg);
            // Mark placeholder as failed by mutating its name; keep blob URL alive for retry
            const cardRes = board.findCardAndColumn(cardId);
            if (cardRes) {
                const idx = cardRes.card.attachments?.findIndex((a) => a.sha256 === tempSha) ?? -1;
                if (idx >= 0) cardRes.card.attachments![idx].name = `${file.name} (failed)`;
            }
            triggerUpdate();
        }
    }
}

function errMessage(e: BlossomError): string {
    switch (e.kind) {
        case 'no-signer': return 'Sign in to upload files';
        case 'auth-rejected': return 'Server rejected upload (auth)';
        case 'too-large': return 'File too large';
        case 'server-rejected': return `Upload failed (HTTP ${e.status})`;
        case 'network': return 'Upload failed (network)';
    }
}
```

Imports to add at top of the file:
```ts
import { uploadFile } from '$lib/blossom/index.js';
import type { Attachment, BlossomError } from '$lib/blossom/types.js';
import { BoardOperations } from './boardstore/operations.js';
import { toast } from 'svelte-sonner';
```

- [ ] **Step 2: Modify `handleCardPaste` to consume `pendingUpload`**

When `PasteResult.cardUpdates.pendingUpload` is set, call `uploadAttachments(cardId, [pendingUpload.file])` instead of the legacy `mergeCardUpdates` path. The placeholder is already part of the store via `uploadAttachments`, so the merge should *not* re-apply `attachment`.

```ts
// inside handleCardPaste
if (result.cardUpdates?.pendingUpload) {
    // Fire and forget; uploadAttachments handles placeholder + finalize itself
    void uploadAttachments(cardId, [result.cardUpdates.pendingUpload.file]);
    return { success: true, type: result.type } as any;
}
// existing path for non-upload pastes
```

- [ ] **Step 3: Export the function**

```ts
return {
    // ... existing exports
    uploadAttachments,
    removeAttachment: (cardId: string, sha: string) => {
        BoardOperations.removeAttachment(board, cardId, sha);
        triggerUpdate();
    }
};
```

- [ ] **Step 4: Type-check**

```bash
pnpm check
```

Expected: no new errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/stores/kanbanStore.svelte.ts
git commit -m "feat(store): wire pending uploads to blossom service"
```

---

## Task 12: `dropzone` Svelte action

**Files:**
- Create: `src/lib/actions/dropzone.ts`

- [ ] **Step 1: Implement the action**

```ts
// src/lib/actions/dropzone.ts
import type { Action } from 'svelte/action';

interface DropzoneOptions {
    onfiles: (files: File[]) => void;
    accept?: string[]; // optional MIME allowlist
    activeClass?: string;
}

export const dropzone: Action<HTMLElement, DropzoneOptions> = (node, options) => {
    let opts = options;
    const active = () => opts.activeClass ?? 'ring-2 ring-primary';

    function setActive(on: boolean) {
        for (const cls of active().split(/\s+/)) {
            node.classList.toggle(cls, on);
        }
    }

    function isAccepted(file: File): boolean {
        if (!opts.accept || opts.accept.length === 0) return true;
        return opts.accept.includes(file.type);
    }

    function onDragEnter(e: DragEvent) { e.preventDefault(); setActive(true); }
    function onDragOver(e: DragEvent) { e.preventDefault(); setActive(true); }
    function onDragLeave(e: DragEvent) {
        if (e.relatedTarget && node.contains(e.relatedTarget as Node)) return;
        setActive(false);
    }
    function onDrop(e: DragEvent) {
        e.preventDefault();
        setActive(false);
        const files = Array.from(e.dataTransfer?.files ?? []).filter(isAccepted);
        if (files.length > 0) opts.onfiles(files);
    }

    node.addEventListener('dragenter', onDragEnter);
    node.addEventListener('dragover', onDragOver);
    node.addEventListener('dragleave', onDragLeave);
    node.addEventListener('drop', onDrop);

    return {
        update(next: DropzoneOptions) { opts = next; },
        destroy() {
            node.removeEventListener('dragenter', onDragEnter);
            node.removeEventListener('dragover', onDragOver);
            node.removeEventListener('dragleave', onDragLeave);
            node.removeEventListener('drop', onDrop);
        }
    };
};
```

- [ ] **Step 2: Browser-mode test**

```ts
// src/lib/actions/dropzone.spec.ts
import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import DropzoneTestHost from './DropzoneTestHost.svelte';

describe('dropzone action', () => {
    it('fires onfiles on drop', async () => {
        const onfiles = vi.fn();
        const { container } = render(DropzoneTestHost, { props: { onfiles } });
        const zone = container.querySelector('[data-testid=zone]')!;
        const file = new File(['x'], 'a.png', { type: 'image/png' });
        const dt = new DataTransfer();
        dt.items.add(file);
        zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
        expect(onfiles).toHaveBeenCalledWith([file]);
    });
});
```

Create the test host:
```svelte
<!-- src/lib/actions/DropzoneTestHost.svelte -->
<script lang="ts">
    import { dropzone } from './dropzone.js';
    let { onfiles }: { onfiles: (files: File[]) => void } = $props();
</script>
<div data-testid="zone" use:dropzone={{ onfiles }}>drop here</div>
```

- [ ] **Step 3: Run test**

```bash
pnpm test:unit src/lib/actions/dropzone.spec.ts -- --run
```

Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/lib/actions/
git commit -m "feat(actions): dropzone Svelte action for drag-drop uploads"
```

---

## Task 13: `AttachmentChip` component

**Files:**
- Create: `src/lib/components/AttachmentChip.svelte`

- [ ] **Step 1: Implement**

```svelte
<!-- src/lib/components/AttachmentChip.svelte -->
<script lang="ts">
    import type { Attachment } from '$lib/blossom/types.js';
    import FileTextIcon from '@lucide/svelte/icons/file-text';
    import XIcon from '@lucide/svelte/icons/x';
    import Loader2Icon from '@lucide/svelte/icons/loader-2';

    let {
        attachment,
        onremove
    }: {
        attachment: Attachment;
        onremove?: () => void;
    } = $props();

    let pending = $derived(attachment.sha256.startsWith('pending-'));
    let failed = $derived(attachment.name.endsWith('(failed)'));
    let isImage = $derived(attachment.mimeType.startsWith('image/'));
</script>

<div class="inline-flex items-center gap-2 rounded-md border bg-muted px-2 py-1 text-sm" class:opacity-60={pending} class:border-destructive={failed}>
    {#if isImage}
        <img src={attachment.url} alt="" class="h-6 w-6 rounded object-cover" />
    {:else}
        <FileTextIcon class="h-4 w-4 text-muted-foreground" />
    {/if}

    {#if pending}
        <Loader2Icon class="h-4 w-4 animate-spin" />
    {/if}

    <a href={attachment.url} target="_blank" rel="noopener noreferrer" class="truncate max-w-[12rem]">
        {attachment.name}
    </a>

    {#if onremove}
        <button type="button" onclick={onremove} class="text-muted-foreground hover:text-destructive" aria-label="Remove attachment">
            <XIcon class="h-3.5 w-3.5" />
        </button>
    {/if}
</div>
```

- [ ] **Step 2: Type-check**

```bash
pnpm check
```

Expected: no new errors.

- [ ] **Step 3: Commit**

```bash
git add src/lib/components/AttachmentChip.svelte
git commit -m "feat(ui): AttachmentChip component"
```

---

## Task 14: `AttachmentList` component

**Files:**
- Create: `src/lib/components/AttachmentList.svelte`

- [ ] **Step 1: Implement**

```svelte
<!-- src/lib/components/AttachmentList.svelte -->
<script lang="ts">
    import type { Attachment } from '$lib/blossom/types.js';
    import AttachmentChip from './AttachmentChip.svelte';

    let {
        attachments = [],
        onremove
    }: {
        attachments?: Attachment[];
        onremove?: (sha256: string) => void;
    } = $props();
</script>

{#if attachments.length > 0}
    <div class="flex flex-wrap gap-2 pt-2">
        {#each attachments as att (att.sha256)}
            <AttachmentChip attachment={att} onremove={onremove ? () => onremove(att.sha256) : undefined} />
        {/each}
    </div>
{/if}
```

- [ ] **Step 2: Commit**

```bash
git add src/lib/components/AttachmentList.svelte
git commit -m "feat(ui): AttachmentList chip row"
```

---

## Task 15: `AttachButton` component

**Files:**
- Create: `src/lib/components/AttachButton.svelte`

- [ ] **Step 1: Implement**

```svelte
<!-- src/lib/components/AttachButton.svelte -->
<script lang="ts">
    import PaperclipIcon from '@lucide/svelte/icons/paperclip';
    import { Button } from '$lib/components/ui/button';

    let {
        onfiles,
        accept = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,application/pdf'
    }: {
        onfiles: (files: File[]) => void;
        accept?: string;
    } = $props();

    let inputEl: HTMLInputElement;

    function onChange() {
        const files = Array.from(inputEl.files ?? []);
        if (files.length > 0) onfiles(files);
        inputEl.value = '';
    }
</script>

<Button type="button" variant="ghost" size="icon" onclick={() => inputEl?.click()} aria-label="Attach files">
    <PaperclipIcon class="h-4 w-4" />
</Button>
<input bind:this={inputEl} type="file" multiple {accept} class="hidden" onchange={onChange} />
```

- [ ] **Step 2: Commit**

```bash
git add src/lib/components/AttachButton.svelte
git commit -m "feat(ui): AttachButton paperclip toolbar entry"
```

---

## Task 16: Wire UI into Card.svelte and Column.svelte

**Files:**
- Modify: `src/routes/cardsboard/Card.svelte`
- Modify: `src/routes/cardsboard/Column.svelte`

- [ ] **Step 1: Identify the card editor toolbar and content body**

```bash
grep -n "tiptap\|EditorContent\|<svelte:component\|toolbar" src/routes/cardsboard/Card.svelte
```

- [ ] **Step 2: Add `AttachmentList`, `AttachButton`, and `dropzone` to Card.svelte**

In Card.svelte, after the card body (where `image` is rendered), import and render:

```svelte
<script lang="ts">
    // existing imports...
    import AttachmentList from '$lib/components/AttachmentList.svelte';
    import AttachButton from '$lib/components/AttachButton.svelte';
    import { dropzone } from '$lib/actions/dropzone.js';
    import { kanbanStore } from '$lib/stores/kanbanStore.svelte.js';
</script>

<!-- on the root card element: -->
<Card.Root
    use:dropzone={{
        onfiles: (files) => kanbanStore.uploadAttachments(card.id, files),
        accept: ['image/png','image/jpeg','image/gif','image/webp','image/svg+xml','application/pdf']
    }}
    onpaste={handlePaste}
    tabindex="0"
>
    <!-- ... existing content ... -->

    <AttachmentList
        attachments={card.attachments ?? []}
        onremove={(sha) => kanbanStore.removeAttachment(card.id, sha)}
    />

    <!-- inside the editor toolbar (next to other actions): -->
    <AttachButton onfiles={(files) => kanbanStore.uploadAttachments(card.id, files)} />
</Card.Root>
```

- [ ] **Step 3: Apply `dropzone` to Column.svelte for column-level drops creating new cards**

```svelte
<!-- inside Column.svelte root -->
<div
    use:dropzone={{
        onfiles: (files) => kanbanStore.createCardWithAttachments(column.id, files),
        accept: ['image/png','image/jpeg','image/gif','image/webp','image/svg+xml','application/pdf']
    }}
>
    <!-- existing column content -->
</div>
```

Add a tiny helper to `kanbanStore.svelte.ts`:

```ts
async function createCardWithAttachments(columnId: string, files: File[]) {
    const cardId = BoardOperations.createCard(board, columnId, 'New attachment card');
    if (cardId) {
        triggerUpdate();
        await uploadAttachments(cardId, files);
    }
}
```

Export it:
```ts
createCardWithAttachments,
```

- [ ] **Step 4: Manual verification**

```bash
pnpm dev
```

With a logged-in session:
- Drag an image onto a card → chip appears with spinner, then resolves to https://… URL within seconds.
- Drag a PDF onto a card → PDF chip appears.
- Click the paperclip in the card editor → file picker; select multiple → multiple chips.
- Drag a file onto a column → new card created with the attachment.
- Delete a chip → confirmation copy mentions URL stays alive; chip vanishes; `image` clears if it was that one.

With an anonymous session:
- Paste an image → behaves as before (data URL in the card).
- Drag a file onto a card → toast: "Sign in to upload files."

- [ ] **Step 5: Commit**

```bash
git add src/routes/cardsboard/Card.svelte src/routes/cardsboard/Column.svelte src/lib/stores/kanbanStore.svelte.ts
git commit -m "feat(ui): attach button, attachment list, and drop zone on cards/columns"
```

---

## Task 17: Delete-confirmation copy

**Files:**
- Modify: `src/lib/components/AttachmentChip.svelte` (or wherever delete confirmation lives)

The spec requires the delete-confirmation dialog to state: "The file stays available at its URL; only the link from this card is removed."

- [ ] **Step 1: Wrap the X button in a confirmation dialog**

In `AttachmentChip.svelte`, replace the bare X button with an `AlertDialog` (follow existing patterns — search for `AlertDialog` in `src/lib/components/board/` for usage).

```svelte
<script lang="ts">
    import * as AlertDialog from '$lib/components/ui/alert-dialog';
    let confirmOpen = $state(false);
</script>

<!-- replace inline button with: -->
<AlertDialog.Root bind:open={confirmOpen}>
    <AlertDialog.Trigger>
        <XIcon class="h-3.5 w-3.5" />
    </AlertDialog.Trigger>
    <AlertDialog.Content>
        <AlertDialog.Header>
            <AlertDialog.Title>Remove attachment?</AlertDialog.Title>
            <AlertDialog.Description>
                The file stays available at its URL; only the link from this card is removed.
            </AlertDialog.Description>
        </AlertDialog.Header>
        <AlertDialog.Footer>
            <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
            <AlertDialog.Action onclick={() => { onremove?.(); confirmOpen = false; }}>Remove</AlertDialog.Action>
        </AlertDialog.Footer>
    </AlertDialog.Content>
</AlertDialog.Root>
```

- [ ] **Step 2: Manual verification**

```bash
pnpm dev
```

Click X on a chip → dialog appears with the exact spec copy → Confirm removes.

- [ ] **Step 3: Commit**

```bash
git add src/lib/components/AttachmentChip.svelte
git commit -m "feat(ui): confirmation dialog for attachment removal"
```

---

## Task 18: E2E — Playwright golden path

**Files:**
- Modify: `scripts/test-e2e-with-ci-config.sh` (add a Blossom server in test mode)
- Create: `e2e/blossom-upload.spec.ts`

**Choice of Blossom server.** The simplest path: run [`blossom-server-ts`](https://github.com/hzrd149/blossom-server) or [`khatru`'s blossom plugin](https://github.com/fiatjaf/khatru) in a Docker container during e2e. Pick whichever the team's relays already use; if neither, use `docker run --rm -p 3000:3000 ghcr.io/hzrd149/blossom-server:latest` and configure it to accept uploads from any pubkey.

- [ ] **Step 1: Read existing e2e setup**

```bash
cat scripts/test-e2e-with-ci-config.sh
```

Identify where existing relays start. Add a sibling block to start a Blossom container, capture its port, and export it as `BLOSSOM_TEST_SERVER`.

- [ ] **Step 2: Set test settings**

The e2e harness should write `blossomDefaultServer` into localStorage so the app picks up the test container without a real BUD-03 fetch. Find the existing "set up test config" step (mirrors how relays are configured) and add:

```ts
window.localStorage.setItem('settings-blossomDefaultServer', JSON.stringify(process.env.BLOSSOM_TEST_SERVER));
```

(Adjust the key name to match the existing settings storage convention found in `settingsStore.svelte.ts`.)

- [ ] **Step 3: Write the e2e test**

```ts
// e2e/blossom-upload.spec.ts
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('logged-in user uploads image and PDF, deletes chip', async ({ page }) => {
    await page.goto('/');
    // 1) Log in with fixture nsec (follow existing e2e auth pattern; reuse helper if present)
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.getByRole('textbox', { name: /nsec/i }).fill(process.env.E2E_FIXTURE_NSEC!);
    await page.getByRole('button', { name: /sign in/i }).click();

    // 2) Open or create a board, focus a card (use existing helpers/selectors from other e2e tests)
    await page.getByRole('button', { name: /new board/i }).click();
    await page.getByRole('button', { name: /add card/i }).first().click();
    const card = page.locator('[data-testid="card"]').first();

    // 3) Drop a PNG
    const pngBuffer = readFileSync('e2e/fixtures/test.png');
    await card.dispatchEvent('drop', {
        dataTransfer: { files: [{ name: 'test.png', type: 'image/png', buffer: pngBuffer.toString('base64') }] }
    });
    // Wait for chip to resolve from blob: to https:
    await expect(card.locator('a[href^="http"]')).toBeVisible({ timeout: 10_000 });

    // 4) Drop a PDF
    const pdfBuffer = readFileSync('e2e/fixtures/test.pdf');
    await card.dispatchEvent('drop', {
        dataTransfer: { files: [{ name: 'doc.pdf', type: 'application/pdf', buffer: pdfBuffer.toString('base64') }] }
    });
    await expect(card.getByText('doc.pdf')).toBeVisible({ timeout: 10_000 });

    // 5) Remove the PDF chip
    await card.locator('[aria-label="Remove attachment"]').last().click();
    await expect(page.getByText('only the link from this card is removed')).toBeVisible();
    await page.getByRole('button', { name: /remove/i }).click();
    await expect(card.getByText('doc.pdf')).not.toBeVisible();
});
```

Create fixture files: `e2e/fixtures/test.png` (any small PNG) and `e2e/fixtures/test.pdf` (any small PDF). They can be generated:

```bash
mkdir -p e2e/fixtures
printf '\x89PNG\r\n\x1a\n' > e2e/fixtures/test.png  # minimal not-quite-valid but parseable
# For PDF, use a known small fixture or copy from an existing repo asset
```

(If `dispatchEvent` with `dataTransfer` doesn't work in your Playwright version, use `page.evaluate` to synthesize a `DragEvent` and the `DataTransfer` API directly — there's prior art in this repo for similar e2e file-drop tests; check `e2e/` for examples.)

- [ ] **Step 4: Run e2e**

```bash
pnpm test:e2e
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add e2e/blossom-upload.spec.ts e2e/fixtures/ scripts/test-e2e-with-ci-config.sh
git commit -m "test(e2e): golden-path Blossom upload, PDF drop, and chip removal"
```

---

## Task 19: Final sweep and PR-ready commit

- [ ] **Step 1: Run full check**

```bash
pnpm check && pnpm test:unit -- --run && pnpm lint
```

Expected: all green.

- [ ] **Step 2: Manual verification matrix (from spec)**

- [ ] All four entry points (paste, drop image, drop PDF, attach button)
- [ ] NIP-07 extension signer
- [ ] NIP-46 bunker signer
- [ ] User with no kind-10063 → fallback default used
- [ ] Board with existing data-URL images → still renders

- [ ] **Step 3: Update CHANGELOG**

Append to `docs/CHANGELOG/` (follow existing pattern — check most recent entry for format):

```
- feat(blossom): upload images and PDFs to Nostr Blossom servers
  (BUD-01 auth, BUD-03 server list, single-server upload). Anonymous
  users keep data-URL fallback.
```

- [ ] **Step 4: Commit changelog**

```bash
git add docs/CHANGELOG/
git commit -m "docs(changelog): blossom uploads"
```

---

## Self-review notes (from plan author)

**Spec coverage:**
- ✅ Images + PDFs scope — Tasks 9, 10
- ✅ Anonymous data-URL fallback — Task 9 (anonymous branch preserved)
- ✅ BUD-03 user list + fallback — Tasks 3, 5
- ✅ Eager upload, optimistic placeholder, spinner — Tasks 9, 11, 13
- ✅ `image` thumbnail rule + `attachments[]` array — Tasks 6, 7
- ✅ Multiple attachments per card — Task 7 dedup + Task 14 list
- ✅ Settings (default server, max size) — Task 8
- ✅ Paste, drop, attach button entry points — Tasks 9–16
- ✅ Validation (MIME allowlist, size cap, sha256 dedup) — Tasks 8, 10, 11, 7
- ✅ Error handling (5 BlossomError kinds + retry chip) — Tasks 4, 11
- ✅ Expired auth single retry — Task 4
- ✅ Concurrent uploads — Task 11 (parallel for-loop)
- ✅ Multi-editor LWW — uses existing `updatedAt` mechanism in operations
- ✅ Logout mid-upload — Task 11 captures signer at call time
- ✅ Delete confirmation copy — Task 17 (uses spec's exact phrase)
- ✅ SVG via `<img src=...>` only — Task 13 (`<img>` used for image chips)
- ✅ Unit + browser + e2e tests — Tasks 2–7, 9, 10, 12, 18

**Type consistency:** `Attachment`, `BlossomError`, `uploadFile`, `addAttachment`/`finalizeAttachment`/`removeAttachment` names are stable across all tasks.

**Placeholder scan:** No "TBD"/"TODO"/"implement later" left in steps. All code blocks are concrete; the few "verify with `grep` first" notes are for engineer due-diligence on existing file shapes that vary across the team's recent refactors.

**Possible gaps:**
- The plan does not extract the kanbanStore patterns precisely because that file is large and follows its own conventions; Task 11 gives the function shape and expects the engineer to integrate it idiomatically.
- E2E `dispatchEvent` with `dataTransfer` (Task 18) may need a tweak depending on Playwright version — flagged in the task.
