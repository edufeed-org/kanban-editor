#!/usr/bin/env -S node --no-warnings --experimental-strip-types
/**
 * import-taskcard.ts
 *
 * Konvertiert ein TaskCards-Board (https://www.taskcards.de/...) in das
 * Nostr-basierte Kanban-Format dieses Projekts (kind 30301 + 30302) und
 * publiziert die Events optional auf einem oder mehreren Relays.
 *
 * Aufruf:
 *   pnpm tsx scripts/import-taskcard.ts \
 *     "https://www.taskcards.de/#/board/<UUID>/view?token=<UUID>" \
 *     [--nsec=<bech32>] \
 *     [--relay=wss://relay.edufeed.org] [--relay=...] \
 *     [--out=board.json] \
 *     [--no-publish] \
 *     [--state=public|unlisted|private]
 *
 * Wenn weder --nsec noch ENV NSEC gesetzt ist, wird ein temporaerer Schluessel
 * generiert. In dem Fall ohne nsec ist das Board nur mit dem ausgegebenen
 * naddr/Pubkey wiederfindbar.
 *
 * Konvertierungs-Regeln:
 * - Spalten: TaskCards `lists`, sortiert nach `position` (aufsteigend)
 * - Karten:  TaskCards `cards`, gruppiert nach `kanbanPosition.listId`,
 *            sortiert nach `kanbanPosition.position`, rank = Index pro Spalte
 * - Beschreibungen sind in TaskCards HTML; sie werden in Markdown umgewandelt
 *   (Best Effort, ohne externe Dependencies)
 * - `link` der Karte wird als `r`-Tag geschrieben (mit leerem Titel)
 * - Anhaenge werden v1 nicht migriert (TaskCards CDN-Links waeren nur fuer
 *   eingeloggte Visitor abrufbar). Hinweise erscheinen im Log.
 *
 * Erkenntnisse zum TaskCards-Zugriff stehen in
 *   ~/.claude/projects/.../memory/taskcards_access.md
 */

import { writeFileSync } from 'node:fs';
import { argv, env, exit } from 'node:process';
import {
	finalizeEvent,
	generateSecretKey,
	getPublicKey,
	nip19,
	type EventTemplate,
	type VerifiedEvent,
} from 'nostr-tools';
import { Relay, useWebSocketImplementation } from 'nostr-tools/relay';

// Node 22+ liefert WebSocket global; nostr-tools/relay benoetigt aber explizite
// Injection. Auf aelteren Versionen koennte hier noch `ws` (npm) eingehaengt werden.
useWebSocketImplementation(globalThis.WebSocket);

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

interface CliArgs {
	url: string;
	nsec: string | null;
	relays: string[];
	out: string | null;
	publish: boolean;
	state: 'public' | 'unlisted' | 'private';
}

function parseArgs(): CliArgs {
	const args = argv.slice(2);
	const result: CliArgs = {
		url: '',
		nsec: env.NSEC ?? null,
		relays: [],
		out: null,
		publish: true,
		state: 'unlisted',
	};
	for (const a of args) {
		if (a.startsWith('--nsec=')) result.nsec = a.slice('--nsec='.length);
		else if (a.startsWith('--relay=')) result.relays.push(a.slice('--relay='.length));
		else if (a.startsWith('--out=')) result.out = a.slice('--out='.length);
		else if (a === '--no-publish') result.publish = false;
		else if (a.startsWith('--state=')) {
			const v = a.slice('--state='.length);
			if (v !== 'public' && v !== 'unlisted' && v !== 'private') {
				console.error(`Unbekannter --state Wert: ${v}`);
				exit(2);
			}
			result.state = v;
		} else if (a === '-h' || a === '--help') {
			printUsage();
			exit(0);
		} else if (!result.url) result.url = a;
		else {
			console.error(`Unbekanntes Argument: ${a}`);
			printUsage();
			exit(2);
		}
	}
	if (!result.url) {
		printUsage();
		exit(2);
	}
	if (result.relays.length === 0) result.relays = ['wss://relay.edufeed.org'];
	return result;
}

function printUsage(): void {
	console.error(
		[
			'Usage:',
			'  import-taskcard.ts <taskcards-url> [options]',
			'',
			'Options:',
			'  --nsec=<bech32>     Nostr-Privatkey (sonst ENV NSEC, sonst zufaellig)',
			'  --relay=<wss>       Relay-URL (mehrfach erlaubt; Default: wss://relay.edufeed.org)',
			'  --out=<path>        Schreibe Events zusaetzlich als JSON-Array',
			'  --no-publish        Nur konvertieren, nicht publizieren',
			'  --state=<state>     publishState: public | unlisted | private (Default: unlisted)',
		].join('\n')
	);
}

// ---------------------------------------------------------------------------
// TaskCards URL parsing
// ---------------------------------------------------------------------------

const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const READ_LINK_RE = new RegExp(
	`(?:.*(?:board|dashboards)/)?(${UUID})(?:/view)?(?:\\?token=(${UUID}))?`,
	'i'
);

function parseLink(url: string): { boardId: string; urlToken: string | null } {
	const m = url.match(READ_LINK_RE);
	if (!m) throw new Error(`Konnte Board-URL nicht parsen: ${url}`);
	return { boardId: m[1].toLowerCase(), urlToken: m[2] ? m[2].toLowerCase() : null };
}

// ---------------------------------------------------------------------------
// TaskCards API
// ---------------------------------------------------------------------------

const TC_BASE = 'https://www.taskcards.de';

interface TcList {
	id: string;
	name: string;
	color: string | null;
	position: number;
}

interface TcCard {
	id: string;
	title: string;
	description: string | null;
	link: string | null;
	color: string | null;
	created: string; // ms as string
	modified: string; // ms as string
	kanbanPosition: { listId: string; position: number } | null;
}

interface TcBoard {
	id: string;
	name: string;
	description: string | null;
	type: number; // 0 = Kanban
	color: string | null;
	private: boolean;
	lists: TcList[];
	cards: TcCard[];
}

async function gqlCreateVisitor(): Promise<string> {
	const r = await fetch(`${TC_BASE}/graphql`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ query: 'mutation{createVisitor{id}}' }),
	});
	if (!r.ok) throw new Error(`createVisitor HTTP ${r.status}`);
	const j = (await r.json()) as { data?: { createVisitor?: { id?: string } }; errors?: unknown };
	const id = j.data?.createVisitor?.id;
	if (!id) throw new Error(`createVisitor returned no id: ${JSON.stringify(j)}`);
	return id;
}

async function grantAccess(visitorId: string, boardId: string, urlToken: string): Promise<void> {
	const r = await fetch(
		`${TC_BASE}/api/boards/${boardId}/permissions/${urlToken}/accesses`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json', token: visitorId },
			body: JSON.stringify({ password: '' }),
		}
	);
	if (r.status !== 201 && r.status !== 200) {
		const body = await r.text().catch(() => '');
		throw new Error(`accessGrant HTTP ${r.status}: ${body}`);
	}
}

async function gqlFetchBoard(visitorId: string, boardId: string): Promise<TcBoard> {
	const query = `query($id:String!){board(id:$id){
    id name description type color private
    lists{id name color position}
    cards{id title description link color created modified kanbanPosition{listId position}}
  }}`;
	const r = await fetch(`${TC_BASE}/graphql`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', token: visitorId },
		body: JSON.stringify({ query, variables: { id: boardId } }),
	});
	if (!r.ok) throw new Error(`board query HTTP ${r.status}`);
	const j = (await r.json()) as { data?: { board?: TcBoard }; errors?: { message: string }[] };
	if (j.errors?.length) throw new Error(`board query errors: ${JSON.stringify(j.errors)}`);
	if (!j.data?.board) throw new Error('board query returned null');
	return j.data.board;
}

// ---------------------------------------------------------------------------
// HTML → Markdown (Best Effort, keine externe Lib)
//
// TaskCards-Karten kommen aus einer Quasar q-editor Komponente und enthalten
// hauptsaechlich <div>, <br>, <b>, <i>, <a>, <ul>/<li>, <strong>/<em>.
// Eine vollstaendige Konvertierung ist hier nicht noetig, weil das Ziel-
// Renderer (TipTap) HTML auch direkt darstellt; trotzdem normalisieren wir
// auf Markdown, damit Karteninhalt natuerlich lesbar bleibt.
// ---------------------------------------------------------------------------

function htmlToMarkdown(html: string | null | undefined): string {
	if (!html) return '';
	let s = html;
	// Entitaeten
	s = s
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'");
	// Inline-Formatierung
	s = s
		.replace(/<\s*(strong|b)\s*>([\s\S]*?)<\s*\/\s*\1\s*>/gi, '**$2**')
		.replace(/<\s*(em|i)\s*>([\s\S]*?)<\s*\/\s*\1\s*>/gi, '*$2*');
	// Links
	s = s.replace(
		/<\s*a\b[^>]*href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\s*\/\s*a\s*>/gi,
		(_m, href, txt) => `[${txt.trim()}](${href})`
	);
	// Listen
	s = s.replace(/<\s*li\s*>([\s\S]*?)<\s*\/\s*li\s*>/gi, '- $1\n');
	s = s.replace(/<\s*\/?\s*ul\s*>/gi, '\n');
	s = s.replace(/<\s*\/?\s*ol\s*>/gi, '\n');
	// <br> und <div> als Zeilenumbrueche
	s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
	s = s.replace(/<\s*\/\s*div\s*>/gi, '\n');
	s = s.replace(/<\s*div[^>]*>/gi, '');
	// Sonstige Tags weg
	s = s.replace(/<[^>]+>/g, '');
	// Whitespace aufraeumen
	s = s.replace(/\r/g, '');
	s = s.replace(/\n{3,}/g, '\n\n');
	return s.trim();
}

// ---------------------------------------------------------------------------
// Konvertierung: TaskCards → Nostr Events
// ---------------------------------------------------------------------------

const KIND_BOARD = 30301;
const KIND_CARD = 30302;

interface BuildOptions {
	authorPubkey: string;
	state: 'public' | 'unlisted' | 'private';
}

interface BuiltEvents {
	board: EventTemplate;
	cards: EventTemplate[];
	naddr: string;
	stats: { columns: number; cards: number; orphanCards: number };
}

function buildEvents(tc: TcBoard, opts: BuildOptions): BuiltEvents {
	if (tc.type !== 0) {
		console.warn(
			`⚠️  TaskCards Board-Typ ist ${tc.type} (0=Kanban). Konvertiere trotzdem die Kanban-Position.`
		);
	}

	const sortedLists = [...tc.lists].sort((a, b) => a.position - b.position);

	// Spalten-Tags fuer das Board-Event
	const colTags: string[][] = sortedLists.map((l, i) => [
		'col',
		l.id,
		l.name,
		String(i),
		l.color ?? '',
	]);

	const description = htmlToMarkdown(tc.description);

	const boardTags: string[][] = [
		['d', tc.id],
		['title', tc.name],
	];
	if (description) boardTags.push(['description', description]);
	boardTags.push(['state', opts.state], ...colTags, ['p', opts.authorPubkey]);
	boardTags.push(['t', 'taskcards-import'], ['client', 'taskcard-importer']);

	const board: EventTemplate = {
		kind: KIND_BOARD,
		created_at: Math.floor(Date.now() / 1000),
		tags: boardTags,
		content: description,
	};

	// Karten gruppieren
	const cardsByList = new Map<string, TcCard[]>();
	let orphanCards = 0;
	for (const c of tc.cards) {
		if (!c.kanbanPosition) {
			orphanCards++;
			continue;
		}
		const arr = cardsByList.get(c.kanbanPosition.listId) ?? [];
		arr.push(c);
		cardsByList.set(c.kanbanPosition.listId, arr);
	}
	for (const [, arr] of cardsByList) {
		arr.sort((a, b) => (a.kanbanPosition!.position - b.kanbanPosition!.position));
	}

	const boardRef = `${KIND_BOARD}:${opts.authorPubkey}:${tc.id}`;

	const cards: EventTemplate[] = [];
	for (const list of sortedLists) {
		const arr = cardsByList.get(list.id) ?? [];
		arr.forEach((c, rank) => {
			const md = htmlToMarkdown(c.description);
			const updatedMs = Number.parseInt(c.modified || c.created || '0', 10) || Date.now();
			const tags: string[][] = [
				['d', c.id],
				['a', boardRef],
				['s', list.id],
				['col_label', list.name],
				['title', c.title || '(Ohne Titel)'],
				['rank', String(rank)],
				['ts', String(updatedMs)],
				['state', opts.state],
			];
			if (md) tags.push(['description', md]);
			if (c.color) tags.push(['color', c.color]);
			if (c.link) tags.push(['r', c.link, '']);
			tags.push(['p', opts.authorPubkey, '', 'author']);

			cards.push({
				kind: KIND_CARD,
				created_at: Math.floor(updatedMs / 1000),
				tags,
				content: md,
			});
		});
	}

	const naddr = nip19.naddrEncode({
		identifier: tc.id,
		pubkey: opts.authorPubkey,
		kind: KIND_BOARD,
	});

	return {
		board,
		cards,
		naddr,
		stats: { columns: sortedLists.length, cards: cards.length, orphanCards },
	};
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

async function publishAll(
	relays: string[],
	events: VerifiedEvent[]
): Promise<{ ok: number; fail: number }> {
	let ok = 0;
	let fail = 0;
	for (const url of relays) {
		console.log(`→ Verbinde zu ${url}...`);
		let relay: Relay;
		try {
			relay = await Relay.connect(url);
		} catch (e) {
			console.error(`  ❌ Connect fehlgeschlagen: ${(e as Error).message}`);
			fail += events.length;
			continue;
		}
		for (const ev of events) {
			try {
				await relay.publish(ev);
				ok++;
			} catch (e) {
				console.error(`  ❌ Publish ${ev.kind}/${shortId(ev)}: ${(e as Error).message}`);
				fail++;
			}
		}
		relay.close();
	}
	return { ok, fail };
}

function shortId(ev: { id?: string; tags: string[][] }): string {
	const d = ev.tags.find((t) => t[0] === 'd')?.[1];
	if (d) return d.slice(0, 8);
	return ev.id?.slice(0, 8) ?? '?';
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function loadSecretKey(arg: CliArgs): { sk: Uint8Array; pubkey: string; ephemeral: boolean } {
	if (arg.nsec) {
		const decoded = nip19.decode(arg.nsec);
		if (decoded.type !== 'nsec') throw new Error(`--nsec ist kein nsec, sondern ${decoded.type}`);
		const sk = decoded.data as Uint8Array;
		return { sk, pubkey: getPublicKey(sk), ephemeral: false };
	}
	const sk = generateSecretKey();
	return { sk, pubkey: getPublicKey(sk), ephemeral: true };
}

async function main(): Promise<void> {
	const args = parseArgs();

	const { boardId, urlToken } = parseLink(args.url);
	console.log(`Board-ID:  ${boardId}`);
	console.log(`URL-Token: ${urlToken ?? '(keiner — oeffentliches Board?)'}`);

	const { sk, pubkey, ephemeral } = loadSecretKey(args);
	if (ephemeral) {
		console.warn(
			`⚠️  Kein --nsec/NSEC angegeben — generiere temporaeren Schluessel.\n` +
				`   nsec=${nip19.nsecEncode(sk)}\n` +
				`   pubkey=${pubkey}\n` +
				`   Sichere den nsec, sonst ist das Board nicht editierbar.`
		);
	} else {
		console.log(`Pubkey:    ${pubkey}`);
	}

	console.log('→ createVisitor()');
	const visitorId = await gqlCreateVisitor();
	console.log(`  visitor=${visitorId.slice(0, 8)}...`);

	if (urlToken) {
		console.log(`→ grantAccess(visitor, board, urlToken)`);
		await grantAccess(visitorId, boardId, urlToken);
	}

	console.log(`→ board(${boardId})`);
	const tc = await gqlFetchBoard(visitorId, boardId);
	console.log(
		`  "${tc.name}" — ${tc.lists.length} Spalten, ${tc.cards.length} Karten (typ=${tc.type}, private=${tc.private})`
	);

	const built = buildEvents(tc, { authorPubkey: pubkey, state: args.state });
	console.log(
		`✓ Konvertiert: ${built.stats.columns} Spalten, ${built.stats.cards} Karten` +
			(built.stats.orphanCards > 0
				? ` (${built.stats.orphanCards} Karten ohne kanbanPosition uebersprungen)`
				: '')
	);

	// Signieren
	const signedBoard = finalizeEvent(built.board, sk);
	const signedCards = built.cards.map((c) => finalizeEvent(c, sk));
	const all = [signedBoard, ...signedCards];

	if (args.out) {
		writeFileSync(args.out, JSON.stringify(all, null, 2), 'utf8');
		console.log(`✓ Geschrieben: ${args.out} (${all.length} Events)`);
	}

	if (args.publish) {
		console.log(`→ Publiziere ${all.length} Events auf ${args.relays.length} Relay(s)...`);
		const { ok, fail } = await publishAll(args.relays, all);
		console.log(`✓ Publish: ${ok} ok, ${fail} fehlgeschlagen`);
	} else {
		console.log('(--no-publish gesetzt, nicht publiziert)');
	}

	console.log('');
	console.log('Naddr (Importieren in Kanban-Editor):');
	console.log(`  ${built.naddr}`);
}

main().catch((e) => {
	console.error(`✗ Fehler: ${(e as Error).message}`);
	if ((e as Error).stack) console.error((e as Error).stack);
	exit(1);
});
