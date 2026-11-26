# NIP-100 Interop (Kanbanstr / NoorNote) — Design

**Date:** 2026-11-25
**Status:** Draft, reviewed against Nostr NIPs (see "Nostr compatibility review")
**Next step:** `docs/superpowers/plans/2026-11-25-nip100-interop.md`

## Summary

Make boards editable in this app, Kanbanstr and NoorNote alike. The wire
format moves to what both clients actually implement of the NIP-100 draft
(nostr-protocol/nips#1665), comments move to NIP-22 (kind 1111), and the
app-private column patch event (kind 8571) is removed. Existing boards are
migrated by their owner.

Sources checked: NIP-100 draft (`vivganes/nips@nip100`), Kanbanstr source
(`vivganes/kanbanstr`, `src/lib/stores/kanban.ts`), NoorNote source
(`77elements/noornote`, `src/addons/feedback-board/`), the live board
`30301:f527cf97…:noornote-feedback`, NIP-01, NIP-09, NIP-22, NIP-31.

## Out of scope (separate specs)

- Tracker cards (`k` tag; git issues 1621/1617, AMB 30142). This spec only
  makes sure they are not misread: see "Card" below.
- Open intake (cards from non-maintainers, NoorNote's rule).
- Threaded comment replies. Comments stay flat.

## Wire format v2

Tags marked *ext* are ours. Other clients ignore them; they are all
multi-letter, so relays do not index them.

### Board — kind 30301, published only by the owner

```jsonc
{
  "kind": 30301,
  "content": "",                                  // MUST be empty
  "tags": [
    ["d", "<board-id>"],
    ["title", "<name>"],
    ["description", "<markdown>"],
    ["alt", "Kanban board: <name>"],
    ["col", "<col-id>", "<col-name>", "<order>", "<color>"], // 5th element ext
    ["p", "<maintainer-pubkey>"],                 // one per maintainer, never the owner
    ["t", "<tag>"],                               // one tag per value
    ["license", "<cc-license>"],                  // ext
    ["state", "<publishState>"]                   // ext
  ]
}
```

- Owner = `event.pubkey`. Parsing drops any `p` equal to `event.pubkey`
  (legacy boards list the owner as first `p`).
- Column names are unique within a board (case-insensitive), because the
  name is the key cards use.

### Card — kind 30302, published by owner or maintainers

```jsonc
{
  "kind": 30302,
  "content": "",
  "tags": [
    ["d", "<card-id>"],
    ["a", "30301:<owner-pubkey>:<board-id>"],
    ["title", "<heading>"],
    ["description", "<markdown>"],
    ["alt", "Kanban card: <heading>"],
    ["s", "<column NAME>"],
    ["rank", "<int>"],
    ["u", "<url>", "<title>"],                    // title element ext
    ["p", "<assignee-pubkey>"],                   // plain, no role element
    ["t", "<label>"],
    ["author", "<original-author-pubkey>"],       // ext, carried forward
    ["name", "<author display name>"],            // ext (existing)
    ["color", "…"], ["image", "…"], ["state", "…"], // ext (existing)
    ["ts", "<updated-at-ms>"],                    // ext (existing, LWW tiebreak)
    ["archived", "1"], ["binned"]                 // tombstone: NoorNote tag + Kanbanstr tag
  ]
}
```

- **Identity** is the `d` tag across authors. Each maintainer's edit is its
  own addressable event (`30302:<their pubkey>:<d>`). A card's state is the
  newest version (`ts`, else `created_at`) among events signed by the owner
  or a maintainer. Every publish carries all fields forward.
- **Column** is resolved from `s`: exact name, then case-insensitive name,
  then legacy column id, else first column.
- **Board ref** is the `a` tag whose value starts with `30301:` (tracker
  cards may carry a second `a` tag).
- **Tracker cards** (any `k` tag) are skipped by the loader until the
  tracker spec ships.
- **Delete** = republish with BOTH `["archived","1"]` (NoorNote) and
  `["binned"]` (Kanbanstr). Neither tag is in the NIP-100 draft; each
  client invented its own. A card is hidden when its winning version
  carries either tag; a newer version without them restores it. No NIP-09
  kind 5: an `a`-addressed deletion would also remove the tombstone just
  published at the same address and let other maintainers' older versions
  resurface.
- **One publish per address per second, never ahead of the clock.** Relays
  keep one event per address and compare `created_at` in whole seconds, so a
  second publish of the same board or card within one second would be
  dropped. Per address, `created_at` is greater than the last one published
  or seen and at most the current second: a publish requested in the same
  second is deferred to the next second and then built from the state at that
  moment; requests during the wait collapse into that one publish. Board
  `created_at` = now; card `created_at` = `floor(ts / 1000)`, or last + 1 when
  that is not greater. The `ts` ext tag keeps the real millisecond time.
- **Column rename** (owner only) republishes the board and every card in
  that column with the new `s`.
- Dropped tags: `col_label`, `label`, `r` (links), `comment-count`, role
  element on `p`.

### Comment — kind 1111 (NIP-22)

```jsonc
{
  "kind": 1111,
  "content": "<plaintext>",
  "tags": [
    ["A", "30302:<card-version-pubkey>:<card-id>"], ["K", "30302"], ["P", "<card-version-pubkey>"],
    ["a", "30302:<card-version-pubkey>:<card-id>"], ["e", "<card-event-id>"],
    ["k", "30302"], ["p", "<card-version-pubkey>"]
  ]
}
```

- Read: `{kinds:[1111], "#A":[…]}` plus legacy `{kinds:[1], "#a":[…]}`,
  where the list holds `30302:<pk>:<card-id>` for every `pk` in owner ∪
  maintainers ∪ card `author`. Write: 1111 only.
- Deletion stays NIP-09 by the comment's author.

### Removed

- Kind 8571 (column order patch): not published, not subscribed, code
  deleted. Column add/rename/reorder/delete become owner-only.

### Snapshot — kind 30303 (app-private, fixed)

Add `["d", "<board-id>:<unix-seconds>"]`. See review finding 1.

## Migration

Runs when the owner opens their own board while logged in, after the fold.
The board event is republished only if it is legacy. Only cards whose
winning version is legacy are republished, each with a fresh `ts` so the
v2 version wins the fold. Cards already in v2 are left alone. Legacy
markers: board has `p` == pubkey, non-empty `content`, or a `t` tag with
more than one value; card has `col_label`, `label`, or `r`.

The check looks only at winning versions that reach the board, so it is
idempotent without a flag: stale legacy versions by maintainers stay on
relays but lose LWW.

Before the owner publishes a board, duplicate column names are made unique
("Name 2", "Name 3"), because the name is the key cards use. A non-owner on
a board that still has duplicate names writes the column id to `s` for the
affected columns; our readers resolve ids.

A legacy card's column is resolved from `s` (name, case-insensitive name,
id), then from the legacy `col_label`. A legacy card whose column still
cannot be resolved is shown in the first column and is not republished.

## Nostr compatibility review

Findings, ordered by damage.

1. **Snapshots overwrite each other (existing bug).** Kind 30303 is in the
   addressable range (30000–39999) and has no `d` tag, so relays treat every
   snapshot by one author as the same event (`d` = "") and keep only the
   newest — across all boards. Fix: unique `d`. Its `r` and `t` tags also
   misuse reserved single-letter tags (URL reference, hashtag); left as is
   because snapshots only go to the private relay.
2. **Board `content` must be empty, and a board must carry no `a` tag.** We
   duplicate the description in `content`. Kanbanstr runs
   `JSON.parse(event.content)` on every board event to detect its old format
   (`kanban.ts:134` and `:982`); the throw is caught per event and the board
   is dropped. So any of our boards with a description is invisible in
   Kanbanstr today. It also treats a board with any `a` tag as legacy and
   then parses `content` as JSON — a future "board → git repo" link must not
   use an `a` tag on the board.
3. **Comment address is not stable.** A card has one coordinate per
   maintainer who edited it. Today comments are queried by the *current*
   `card.author`, so comments vanish from view when another maintainer edits
   the card. v2 queries all possible coordinates. NoorNote does the same.
4. **NIP-09 cannot delete a multi-author card.** A kind 5 only removes the
   signer's own version; other maintainers' versions resurface. Hence the
   tombstone (`archived` + Kanbanstr's `binned`, see Card → Delete).
5. **Multi-value `t` tag.** `["t","a","b","c"]` — relays index only the
   first value. v2 writes one `t` per value.
6. **Kind 1 comments leak into social feeds** and lack `K`/`k`. Fixed by
   NIP-22.
7. **Second `a` tag on tracker cards.** NIP-100 reuses `a` for a tracked
   addressable event. Readers must select the board ref by `30301:` prefix,
   not "first `a` tag".
8. **`state: private` is not private.** Events on public relays are
   readable by anyone regardless of the tag. Not changed here; worth a
   separate look at which relays draft boards are sent to.

No issue found with: kinds 30301/30302 (unregistered, but used
consistently by both clients), `#A`/`#a`/`#p`/`#d` filters (single-letter,
indexed per NIP-01), `alt` (NIP-31), ephemeral kinds 20000/20001, shortlink
kind 30491 (has a `d`).

## Accepted limits

- Cards from NoorNote users who are not maintainers stay hidden (intake
  spec).
- Legacy boards whose 30301 was published by an editor (owner in first `p`,
  different `pubkey`) will show the editor as owner. The publish guard
  should have prevented these; none are known.
- Link titles survive only between our own clients (`u` third element).
- A card deleted here lands in Kanbanstr's bin, where a maintainer can restore it: bin, archive and
  delete are distinct states that the draft does not define. See "Open questions for the NIP-100
  draft" in `docs/GUIDES/Kanban-NIP.md`.
