// src/routes/b/[...path]/+page.ts
// Kurzlinks: /b/<autor>/<slug> (autor = NIP-05 oder npub) oder legacy /b/<slug>

import type { PageLoad } from './$types';

export const load: PageLoad = ({ params }) => {
    const parts = params.path.split('/').filter(Boolean);
    return parts.length === 2 ? { author: parts[0], slug: parts[1] } : { author: null, slug: parts[0] ?? '' };
};

// Disable prerendering for dynamic routes
export const prerender = false;
