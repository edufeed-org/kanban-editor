<script lang="ts">
	import { renderMarkdown } from './renderMarkdown.js';

	interface Props {
		content: string;
		class?: string;
	}

	let { content = '', class: className = '' }: Props = $props();

	// Markdown rendern und mit DOMPurify sanitisieren (Inhalte stammen von fremden Nostr-Events)
	// Only after mount: the server renders '' (no DOM for DOMPurify), and hydration keeps the server's {@html} value
	let mounted = $state(false);
	$effect(() => {
		mounted = true;
	});
	let renderedHtml = $derived(mounted ? renderMarkdown(content) : '');
</script>

<div class="markdown-rendered prose prose-sm max-w-none dark:prose-invert {className}">
	{@html renderedHtml}
</div>

<style>
	/* Styling für gerendertes Markdown */
	.markdown-rendered :global(h1) {
		font-size: 1.5em;
		font-weight: bold;
		margin-top: 0.5em;
		margin-bottom: 0.5em;
	}
	
	.markdown-rendered :global(h2) {
		font-size: 1.3em;
		font-weight: bold;
		margin-top: 0.5em;
		margin-bottom: 0.5em;
	}
	
	.markdown-rendered :global(h3) {
		font-size: 1.1em;
		font-weight: bold;
		margin-top: 0.5em;
		margin-bottom: 0.5em;
	}
	
	.markdown-rendered :global(ul),
	.markdown-rendered :global(ol) {
		padding-left: 1.5em;
		margin-top: 0.5em;
		margin-bottom: 0.5em;
		list-style: inherit;
	}
	
	.markdown-rendered :global(ul) {
		list-style-type: disc;
	}
	
	.markdown-rendered :global(ol) {
		list-style-type: decimal;
	}
	
	.markdown-rendered :global(li) {
		display: list-item;
		margin-top: 0.25em;
	}
	
	.markdown-rendered :global(blockquote) {
		border-left: 4px solid var(--primary);
		padding-left: 1em;
		margin-left: 0;
		margin-top: 0.5em;
		margin-bottom: 0.5em;
		font-style: italic;
		color: var(--foreground);
		background-color: rgba(0, 0, 0, 0.05);
	}
	
	/* Dark mode für blockquote */
	:global(.dark) .markdown-rendered :global(blockquote) {
		background-color: rgba(255, 255, 255, 0.05);
	}
	
	/* Code Styles */
	.markdown-rendered :global(code) {
		background-color: rgba(0, 0, 0, 0.1);
		color: var(--foreground);
		padding: 0.2em 0.4em;
		border-radius: 3px;
		font-family: monospace;
		font-size: 0.9em;
	}
	
	:global(.dark) .markdown-rendered :global(code) {
		background-color: rgba(255, 255, 255, 0.1);
	}
	
	.markdown-rendered :global(pre) {
		background-color: rgba(0, 0, 0, 0.1);
		color: var(--foreground);
		padding: 1em;
		border-radius: 5px;
		overflow-x: auto;
		margin-top: 0.5em;
		margin-bottom: 0.5em;
	}
	
	:global(.dark) .markdown-rendered :global(pre) {
		background-color: rgba(255, 255, 255, 0.1);
	}
	
	.markdown-rendered :global(pre code) {
		background: none;
		color: inherit;
		padding: 0;
	}
	
	/* Links */
	.markdown-rendered :global(a) {
		color: var(--primary);
		text-decoration: underline;
	}
	
	.markdown-rendered :global(a:hover) {
		opacity: 0.8;
	}
	
	/* Paragraphs */
	.markdown-rendered :global(p) {
		margin-top: 0.5em;
		margin-bottom: 0.5em;
	}
	
	.markdown-rendered :global(p:first-child) {
		margin-top: 0;
	}
	
	.markdown-rendered :global(p:last-child) {
		margin-bottom: 0;
	}
	
	/* Horizontal Rule */
	.markdown-rendered :global(hr) {
		border: none;
		border-top: 1px solid var(--border);
		margin: 1em 0;
		height: 0;
		display: block;
	}
	
	/* Teaser Separator (+++  Marker) */
	.markdown-rendered :global(hr.teaser-separator) {
		border-top: 2px dashed color-mix(in oklch, var(--muted-foreground) 40%, transparent);
		margin: 1.5em 0;
	}
	
	/* Strong/Bold */
	.markdown-rendered :global(strong) {
		font-weight: 600;
	}
	
	/* Emphasis/Italic */
	.markdown-rendered :global(em) {
		font-style: italic;
	}
</style>
