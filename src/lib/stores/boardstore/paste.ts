// src/lib/stores/boardstore/paste.ts
// Paste-Handler für Cards und Columns

import type { Card } from '../../classes/BoardModel.js';

export class PasteHandler {
    /**
     * Merged Paste-Daten mit bestehender Card
     */
    public static mergeCardUpdates(existingCard: Card, pastedData: any): Partial<any> {
        const updates: any = {};

        // Merge content
        if (pastedData.content) {
            updates.content = existingCard.content
                ? `${existingCard.content}\n\n${pastedData.content}`
                : pastedData.content;
        }

        // Merge labels (unique)
        if (pastedData.labels && Array.isArray(pastedData.labels)) {
            const existingLabels = new Set(existingCard.labels || []);
            const newLabels = [...existingLabels];
            
            for (const label of pastedData.labels) {
                if (!existingLabels.has(label)) {
                    newLabels.push(label);
                }
            }
            updates.labels = newLabels;
        }

        // Update image if provided
        if (pastedData.image) {
            updates.image = pastedData.image;
        }

        // Update color if provided
        if (pastedData.color) {
            updates.color = pastedData.color;
        }

        // Merge links (unique by URL)
        if (pastedData.links && Array.isArray(pastedData.links)) {
            const existingUrls = new Set((existingCard.links || []).map(l => l.url));
            const newLinks = [...(existingCard.links || [])];
            
            for (const link of pastedData.links) {
                if (!existingUrls.has(link.url)) {
                    newLinks.push(link);
                }
            }
            updates.links = newLinks;
        }

        return updates;
    }
}
