/**
 * Text Paste Handler
 * 
 * Verarbeitet Text aus der Zwischenablage:
 * - HTML → Markdown konvertieren
 * - Plain Text → Direkt übernehmen
 * - Markdown → Direkt übernehmen
 */

import { htmlToMarkdown } from '$lib/components/ui/markdown/conversion.js';
import type { IPasteHandler, PasteContext, PasteResult, ClipboardData } from '../types.js';

export class TextPasteHandler implements IPasteHandler {
    readonly name = 'Text Handler';
    readonly priority = 0; // Niedrigste Priorität (Fallback)
    
    async canHandle(data: ClipboardData): Promise<boolean> {
        // Text ist der Fallback, aber HTML-only Inhalte sollten auch erkannt werden
        const result = (data.text.trim().length > 0) || (data.html.trim().length > 0);
        console.log('TextPasteHandler.canHandle:', { textLen: data.text.length, htmlLen: data.html.length, result });
        return result;
    }
    
    async handle(data: ClipboardData, context: PasteContext): Promise<PasteResult> {
        try {
            let content: string;
            let isHtml = false;
            
            // Versuche HTML zu extrahieren (für bessere Formatierung)
            if (data.html.trim().length > 0) {
                isHtml = true;
                // Konvertiere HTML zu Markdown
                content = htmlToMarkdown(data.html).trim();
            } else {
                // Fallback zu Plain Text
                content = data.text;
            }
            
            if (!content || content.trim().length === 0) {
                return { success: false, type: 'text', error: 'Kein Text gefunden' };
            }
            
            const cardUpdates = this.createCardUpdates(content, context);
            
            return {
                success: true,
                type: 'text',
                cardUpdates,
                debug: isHtml ? 'HTML → Markdown konvertiert' : 'Plain Text übernommen'
            };
        } catch (error) {
            return {
                success: false,
                type: 'text',
                error: `Text-Verarbeitung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`
            };
        }
    }
    
    private createCardUpdates(content: string, context: PasteContext) {
        if (context.target === 'card') {
            // Update existierende Card: Append Text
            return {
                content: `\n\n${content}`
            };
        } else {
            // Neue Card erstellen
            // Versuche erste Zeile als Heading zu extrahieren
            const lines = content.split('\n');
            const firstLine = lines[0].trim();
            const restContent = lines.slice(1).join('\n').trim();
            
            // Wenn erste Zeile kurz ist (< 60 Zeichen), nutze sie als Heading
            if (firstLine.length > 0 && firstLine.length < 60 && !firstLine.startsWith('#')) {
                return {
                    heading: firstLine,
                    content: restContent || content,
                    labels: ['text']
                };
            } else {
                // Nutze erste 50 Zeichen als Heading
                const heading = content.substring(0, 50).trim() + (content.length > 50 ? '...' : '');
                return {
                    heading,
                    content,
                    labels: ['text']
                };
            }
        }
    }
}
