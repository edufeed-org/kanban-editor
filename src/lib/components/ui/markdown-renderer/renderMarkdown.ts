import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { isFullyHtml, normalizeBrTags } from '$lib/components/ui/markdown/conversion.js';

// Markdown-it Instanz mit sinnvollen Optionen
const md = new MarkdownIt({
	html: true, // HTML erlauben (für bereits konvertierte Inhalte) – wird danach sanitisiert
	linkify: true, // URLs automatisch zu Links konvertieren
	typographer: true, // Typografische Ersetzungen (Anführungszeichen etc.)
	breaks: true // Zeilenumbrüche als <br> rendern
});

// nostr:npub1…/nevent1…/naddr1… (NIP-21) become links to njump.me, shown shortened
const NOSTR_GATEWAY = 'https://njump.me/';
md.linkify.add('nostr:', {
	validate: /^(?:npub|nprofile|note|nevent|naddr)1[02-9ac-hj-np-z]+/,
	normalize: (match) => {
		const id = match.url.slice('nostr:'.length);
		match.url = NOSTR_GATEWAY + id;
		match.text = id.length > 24 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
	}
});

// Links in neuem Tab öffnen
const defaultLinkOpen =
	md.renderer.rules.link_open ||
	((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
	// explicit [text](nostr:…) links: browsers have no handler for the scheme
	const href = tokens[idx].attrGet('href') ?? '';
	if (href.startsWith('nostr:')) tokens[idx].attrSet('href', NOSTR_GATEWAY + href.slice('nostr:'.length));
	tokens[idx].attrSet('target', '_blank');
	tokens[idx].attrSet('rel', 'noopener noreferrer');
	return defaultLinkOpen(tokens, idx, options, env, self);
};

// URLs in Markdown-Bild/Link-Syntax vor linkify schützen
// Verhindert, dass ![alt](url) oder [text](url) URLs doppelt verlinkt werden
function protectMarkdownUrls(text: string): { processed: string; urlMap: Map<string, string> } {
	const urlMap = new Map<string, string>();
	let counter = 0;

	const processed = text.replace(/(!?\[[^\]]*\])\(([^)]+)\)/g, (match, prefix: string, url: string) => {
		// Nur URLs schützen, die linkify erkennen würde
		if (/https?:\/\/|ftp:\/\/|www\./i.test(url)) {
			const key = `__MDPROT_${counter++}__`;
			urlMap.set(key, url);
			return `${prefix}(${key})`;
		}
		return match;
	});

	return { processed, urlMap };
}

// Nur YouTube-Embeds (vom UrlPasteHandler erzeugt) als iframe zulassen
const YOUTUBE_EMBED = /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\//;
let hooksInstalled = false;

export function sanitizeHtml(html: string): string {
	// Fail closed: ohne DOM (SSR/Prerender) nichts rendern. Inhalte kommen ohnehin erst clientseitig von Nostr.
	if (!DOMPurify.isSupported) return '';
	if (!hooksInstalled) {
		DOMPurify.addHook('uponSanitizeElement', (node, data) => {
			if (data.tagName === 'iframe' && !YOUTUBE_EMBED.test((node as Element).getAttribute('src') ?? '')) {
				node.parentNode?.removeChild(node);
			}
		});
		hooksInstalled = true;
	}
	return DOMPurify.sanitize(html, {
		ADD_TAGS: ['iframe'],
		ADD_ATTR: ['target', 'allowfullscreen', 'frameborder']
	});
}

export function renderMarkdown(content: string): string {
	if (!content) return '';

	// Vollständiges HTML durchlassen (aber sanitisiert)
	if (isFullyHtml(content)) return sanitizeHtml(content);

	// <br>-Tags normalisieren (können von Turndown/TipTap stammen)
	const { processed, urlMap } = protectMarkdownUrls(normalizeBrTags(content));

	let html = md.render(processed);

	// Geschützte URLs wiederherstellen – VOR dem Sanitisieren
	for (const [key, url] of urlMap) {
		html = html.replaceAll(key, url);
	}

	return sanitizeHtml(html);
}
