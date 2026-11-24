// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderMarkdown } from './renderMarkdown.js';

describe('renderMarkdown sanitizing', () => {
	it('strips event handlers from images (markdown and fully-HTML paths)', () => {
		for (const input of ['<img src=x onerror=alert(1)>', 'Text **bold**\n\n<img src=x onerror=alert(1)>']) {
			const html = renderMarkdown(input);
			expect(html).not.toMatch(/onerror/i);
		}
	});

	it('removes script tags', () => {
		expect(renderMarkdown('<script>alert(1)</script>')).not.toMatch(/<script/i);
		expect(renderMarkdown('hi\n\n<script>alert(1)</script>')).not.toMatch(/<script/i);
	});

	it('removes non-YouTube and javascript: iframes', () => {
		expect(renderMarkdown('<iframe src="javascript:alert(1)"></iframe>')).not.toMatch(/iframe/i);
		expect(renderMarkdown('<iframe src="https://evil.example/embed/x"></iframe>')).not.toMatch(/iframe/i);
	});

	it('removes javascript: links', () => {
		expect(renderMarkdown('[x](javascript:alert(1))')).not.toMatch(/href="javascript:/i);
		expect(renderMarkdown('<a href="javascript:alert(1)">x</a>')).not.toMatch(/href="javascript:/i);
	});

	it('keeps YouTube embeds as produced by UrlPasteHandler', () => {
		const html = renderMarkdown(
			'[Video ansehen](https://youtu.be/abc)\n\n<iframe width="560" height="315" src="https://www.youtube.com/embed/abc" frameborder="0" allowfullscreen></iframe>'
		);
		expect(html).toContain('<iframe');
		expect(html).toContain('src="https://www.youtube.com/embed/abc"');
		expect(renderMarkdown('<iframe src="https://www.youtube-nocookie.com/embed/abc"></iframe>')).toContain('<iframe');
	});

	it('keeps normal markdown links (with target/rel) and images', () => {
		const html = renderMarkdown('[Link](https://example.com/a) and ![Bild](https://example.com/b.png)');
		expect(html).toContain('href="https://example.com/a"');
		expect(html).toContain('target="_blank"');
		expect(html).toContain('rel="noopener noreferrer"');
		expect(html).toContain('src="https://example.com/b.png"');
	});
});
