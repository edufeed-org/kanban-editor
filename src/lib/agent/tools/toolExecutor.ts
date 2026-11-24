/**
 * Tool Executor - Führt Tool-Calls aus
 * 
 * Dispatcht Tool-Aufrufe an die entsprechenden BoardOperations.
 * Jeder Tool-Call wird einzeln ausgeführt und Ergebnisse gesammelt.
 */

import type { Board, Column, Card, Comment as CommentType } from '$lib/classes/BoardModel';
import { BoardOperations } from '$lib/stores/boardstore/operations';
import type { NostrIntegration } from '$lib/stores/boardstore/nostr';

// OER Tool Imports
import {
    executeSearchOer,
    executeAddCardsFromOer,
    executeListOerSources,
    executeSearchOerForCard,
    type SearchOerArgs,
    type AddCardsFromOerArgs,
    type SearchOerForCardArgs
} from './oer/index.js';

// URL Content Import Tool
import {
    executeImportUrlContent,
    type ImportUrlContentArgs
} from './url/index.js';

// ============================================================================
// JSON Repair Utilities
// ============================================================================

/**
 * Escaped echte Control-Characters (Newlines, Tabs, etc.) innerhalb von JSON-Strings
 * 
 * Problem: LLMs (besonders Ollama) senden manchmal echte Newlines statt \n in JSON-Strings.
 * Das führt zu "bad control character in string literal" Fehlern.
 * 
 * Diese Funktion durchläuft den JSON-String und escaped alle Control-Characters
 * die innerhalb von String-Werten (zwischen Anführungszeichen) vorkommen.
 */
function escapeControlCharsInJsonStrings(jsonStr: string): string {
    let result = '';
    let inString = false;
    let escapeNext = false;
    
    for (let i = 0; i < jsonStr.length; i++) {
        const char = jsonStr[i];
        const charCode = jsonStr.charCodeAt(i);
        
        if (escapeNext) {
            result += char;
            escapeNext = false;
            continue;
        }
        
        if (char === '\\' && inString) {
            result += char;
            escapeNext = true;
            continue;
        }
        
        if (char === '"') {
            result += char;
            inString = !inString;
            continue;
        }
        
        // Wenn wir in einem String sind und ein Control-Character finden
        if (inString && charCode < 32) {
            // Escape das Control-Character
            if (charCode === 10) { // Newline
                result += '\\n';
            } else if (charCode === 13) { // Carriage Return
                result += '\\r';
            } else if (charCode === 9) { // Tab
                result += '\\t';
            } else if (charCode === 8) { // Backspace
                result += '\\b';
            } else if (charCode === 12) { // Form Feed
                result += '\\f';
            } else {
                // Andere Control-Characters als Unicode-Escape
                result += '\\u' + charCode.toString(16).padStart(4, '0');
            }
            continue;
        }
        
        result += char;
    }
    
    return result;
}

/**
 * Versucht fehlerhaftes JSON zu reparieren
 * Häufige LLM-Fehler:
 * - Extra Zeichen nach dem JSON
 * - Fehlende schließende Klammern
 * - Doppelt escapte Zeilenumbrüche (\\n statt \n)
 * - Unescapte Sonderzeichen in Strings
 * - Echte Newlines/Control-Characters in JSON-Strings (müssen escaped werden)
 */
function attemptJsonRepair(jsonStr: string): string {
    let repaired = jsonStr.trim();
    
    // 0. KRITISCH: Escape echte Newlines/Tabs innerhalb von JSON-Strings
    // LLMs (besonders Ollama) senden manchmal echte Control-Characters statt \n
    // Das verursacht "bad control character in string literal" Fehler
    repaired = escapeControlCharsInJsonStrings(repaired);
    
    // 1. Korrigiere doppelt escapte Zeilenumbrüche/Tabs
    // LLMs erzeugen manchmal \\n statt \n in JSON-Strings
    // Wir müssen vorsichtig sein: nur innerhalb von String-Werten korrigieren
    repaired = repaired.replace(/\\\\n/g, '\\n');
    repaired = repaired.replace(/\\\\t/g, '\\t');
    repaired = repaired.replace(/\\\\r/g, '\\r');
    
    // 1. Entferne Markdown-Codeblöcke
    if (repaired.includes('```json')) {
        const match = repaired.match(/```json\s*([\s\S]*?)\s*```/);
        if (match) {
            repaired = match[1];
        }
    } else if (repaired.includes('```')) {
        const match = repaired.match(/```\s*([\s\S]*?)\s*```/);
        if (match) {
            repaired = match[1];
        }
    }
    
    // 2. Finde das erste { und letzte passende }
    const firstBrace = repaired.indexOf('{');
    if (firstBrace === -1) return repaired;
    
    // Zähle Klammern um das Ende des JSON-Objekts zu finden
    let depth = 0;
    let inString = false;
    let escapeNext = false;
    let lastValidEnd = -1;
    
    for (let i = firstBrace; i < repaired.length; i++) {
        const char = repaired[i];
        
        if (escapeNext) {
            escapeNext = false;
            continue;
        }
        
        if (char === '\\' && inString) {
            escapeNext = true;
            continue;
        }
        
        if (char === '"' && !escapeNext) {
            inString = !inString;
            continue;
        }
        
        if (inString) continue;
        
        if (char === '{' || char === '[') {
            depth++;
        } else if (char === '}' || char === ']') {
            depth--;
            if (depth === 0) {
                lastValidEnd = i;
                break; // Erstes vollständiges Objekt gefunden
            }
        }
    }
    
    // 3. Schneide nach dem ersten vollständigen JSON-Objekt ab
    if (lastValidEnd !== -1 && lastValidEnd < repaired.length - 1) {
        const afterJson = repaired.substring(lastValidEnd + 1).trim();
        if (afterJson.length > 0) {
            console.warn('⚠️ JSON hatte extra Zeichen nach Ende, bereinigt:', afterJson.substring(0, 50));
            repaired = repaired.substring(firstBrace, lastValidEnd + 1);
        }
    }
    
    // 4. Falls Klammern nicht balanciert sind, versuche zu reparieren
    if (depth > 0) {
        console.warn(`⚠️ JSON hat ${depth} fehlende schließende Klammern, ergänze...`);
        // Analysiere welche Klammern fehlen
        let bracketStack: string[] = [];
        inString = false;
        escapeNext = false;
        
        for (let i = 0; i < repaired.length; i++) {
            const char = repaired[i];
            
            if (escapeNext) { escapeNext = false; continue; }
            if (char === '\\' && inString) { escapeNext = true; continue; }
            if (char === '"' && !escapeNext) { inString = !inString; continue; }
            if (inString) continue;
            
            if (char === '{') bracketStack.push('}');
            else if (char === '[') bracketStack.push(']');
            else if (char === '}' || char === ']') bracketStack.pop();
        }
        
        // Füge fehlende Klammern in umgekehrter Reihenfolge hinzu
        const missingBrackets = bracketStack.reverse().join('');
        if (missingBrackets) {
            console.warn('⚠️ Ergänze fehlende Klammern:', missingBrackets);
            repaired += missingBrackets;
        }
    }
    
    return repaired;
}

// ============================================================================
// Encoding Validation (UTF-8 / Mojibake Guard)
// ============================================================================

function hasReplacementChar(value: string): boolean {
    return value.includes('\uFFFD') || value.includes('�');
}

// Common UTF-8 -> Latin-1 mojibake patterns (e.g. "pädagogik" -> "pÃ¤dagogik")
const MOJIBAKE_PATTERN = /(Ã¤|Ã¶|Ã¼|ÃŸ|Ã„|Ã–|Ãœ|Â|â€™|â€œ|â€|â€“|â€”)/;

function hasMojibake(value: string): boolean {
    return MOJIBAKE_PATTERN.test(value);
}

function validateUtf8Text(value: string, label: string): string | null {
    if (!value) return null;
    if (hasReplacementChar(value) || hasMojibake(value)) {
        return `${label} enthält fehlerhafte Zeichenkodierung (UTF-8 bitte, keine "Ã¤"/"�").`;
    }
    return null;
}

function isHeadingBlock(block: string): boolean {
    const trimmed = block.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('#')) return true;
    if (/^(titel|gedicht|überschrift|thema)\s*:/i.test(trimmed)) return true;
    const lines = trimmed.split(/\r?\n/);
    if (lines.length === 1) {
        const line = lines[0].trim();
        const hasSentencePunctuation = /[.!?]/.test(line);
        if (line.length <= 80 && !hasSentencePunctuation) return true;
    }
    return false;
}

function ensurePreviewMarker(content: string): string {
    if (!content) return content;

    const cleaned = content
        .split(/\r?\n/)
        .filter((line) => line.trim() !== '+++')
        .join('\n')
        .trim();

    const blocks = cleaned.split(/\r?\n\r?\n/);
    if (blocks.length <= 1) {
        return `${cleaned}\n\n+++`;
    }

    const firstBlock = blocks[0];
    const insertIndex = isHeadingBlock(firstBlock) && blocks.length > 1 ? 1 : 0;

    const before = blocks.slice(0, insertIndex + 1).join('\n\n');
    const after = blocks.slice(insertIndex + 1).join('\n\n');

    if (!after) {
        return `${before}\n\n+++`;
    }

    return `${before}\n\n+++\n\n${after}`;
}

function stripRedundantTitle(title: string, content: string): string {
    if (!title || !content) return content;
    const trimmed = content.trimStart();
    const [firstLine, ...rest] = trimmed.split(/\r?\n/);
    const normalizedTitle = title.trim().toLowerCase();
    const normalizedLine = firstLine.trim().toLowerCase();

    if (normalizedLine === normalizedTitle) {
        return rest.join('\n').trimStart();
    }

    if (normalizedLine.startsWith('titel:') || normalizedLine.startsWith('title:')) {
        const value = normalizedLine.replace(/^(titel|title)\s*:\s*/i, '').trim();
        if (value === normalizedTitle) {
            return rest.join('\n').trimStart();
        }
    }

    return content;
}

// ============================================================================
// Types
// ============================================================================

export interface ToolCall {
    id: string;
    type: 'function';
    function: {
        name: string;
        arguments: string; // JSON string
    };
}

export interface ToolResult {
    tool_call_id: string;
    tool_name: string;
    success: boolean;
    result?: any;
    error?: string;
}

export interface ExecutionContext {
    board: Board;
    currentUserPubkey: string | null;
    currentUserName: string | null;
    nostrIntegration?: NostrIntegration;
    // BoardStore reference for direct API calls
    boardStore?: {
        createColumn: (name: string, color?: string, options?: { publish?: boolean }) => string;
        updateColumn: (columnId: string, updates: any) => void;
        deleteColumn: (columnId: string, options?: { publish?: boolean }) => void;
        createCard: (columnId: string, heading: string, content?: string, options?: { publish?: boolean }) => string;
        editCard: (cardId: string, updates: any) => void;
        deleteCard: (cardId: string) => Promise<void>;
        moveCard: (cardId: string, fromColumnId: string, toColumnId: string) => void;
        updateBoardMeta: (updates: { name?: string; description?: string; tags?: string[] }) => void;
        publishColumnPatchBatch?: (args: {
            columns?: Array<{ id: string; name?: string; color?: string }>;
            deletedColumnIds?: string[];
            columnOrder?: string[];
            cardIdsToPublish?: string[];
        }) => void;
        publishBoardIfOwner?: () => void;
    };
    triggerUpdate: () => void;
    /** Rückfrage beim Nutzer vor destruktiven Tools; false = abbrechen. Ohne confirm wird ohne Rückfrage ausgeführt. */
    confirm?: (message: string) => boolean | Promise<boolean>;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Findet eine Spalte anhand des Namens (case-insensitive)
 */
function findColumnByName(board: Board, name: string): Column | undefined {
    const lowerName = name.toLowerCase().trim();
    return board.columns.find(col => 
        col.name.toLowerCase().trim() === lowerName
    );
}

/**
 * Findet eine Spalte anhand der ID
 */
function findColumnById(board: Board, columnId: string): Column | undefined {
    return board.findColumn(columnId);
}

/**
 * Findet eine Karte anhand der ID im gesamten Board
 */
function findCardById(board: Board, cardId: string): { card: Card; column: Column } | null {
    return board.findCardAndColumn(cardId);
}

/**
 * Findet eine Karte anhand des Titels (partial match, case-insensitive)
 */
function findCardByTitle(board: Board, title: string): { card: Card; column: Column } | null {
    const lowerTitle = title.toLowerCase().trim();
    
    for (const column of board.columns) {
        for (const card of column.cards) {
            if (card.heading.toLowerCase().includes(lowerTitle)) {
                return { card, column };
            }
        }
    }
    return null;
}

/**
 * Löst eine Spalten-Referenz auf (kann Name oder ID sein)
 */
function resolveColumn(board: Board, columnRef: string): Column | undefined {
    // Erst nach ID suchen
    const byId = findColumnById(board, columnRef);
    if (byId) return byId;
    
    // Dann nach Name suchen
    return findColumnByName(board, columnRef);
}

/**
 * Löst eine Karten-Referenz auf (kann ID oder Titel sein)
 */
function resolveCard(board: Board, cardRef: string): { card: Card; column: Column } | null {
    // Erst nach ID suchen
    const byId = findCardById(board, cardRef);
    if (byId) return byId;
    
    // Dann nach Titel suchen
    return findCardByTitle(board, cardRef);
}

// ============================================================================
// Tool Execution Functions
// ============================================================================

async function executeCreateBoard(args: any, ctx: ExecutionContext): Promise<ToolResult> {
    // create_board ist deprecated - verwende populate_board stattdessen
    console.warn('⚠️ create_board aufgerufen - leite zu populate_board um');
    return await executePopulateBoard(args, ctx);
}

/**
 * Befüllt das aktuelle Board mit Inhalt zu einem Thema
 * - Setzt Titel und Beschreibung
 * - Erstellt/nutzt Spalten
 * - Fügt Karten mit Inhalt hinzu
 * - Optional: Löscht unpassende Spalten (removeUnusedColumns)
 */
async function executePopulateBoard(args: any, ctx: ExecutionContext): Promise<ToolResult> {
    const { title, description } = args;
    
    // columns kann als String (JSON) oder als Array kommen - beide Fälle behandeln
    let columns = args.columns;
    if (typeof columns === 'string') {
        try {
            // Wichtig: Erst Control-Characters escapen bevor JSON.parse
            const cleanedColumns = escapeControlCharsInJsonStrings(columns);
            columns = JSON.parse(cleanedColumns);
            console.log('🔧 populate_board: columns war ein String, geparst zu Array');
        } catch (e) {
            console.error('❌ populate_board: columns konnte nicht geparst werden:', e);
            return {
                tool_call_id: '',
                tool_name: 'populate_board',
                success: false,
                error: `columns JSON konnte nicht geparst werden: ${e}`
            };
        }
    }
    
    // Nur auf ausdrücklichen Wunsch löschen – sonst kann die KI das Board leeren
    const effectiveRemoveUnusedColumns = args.removeUnusedColumns === true;

    console.log('🎨 populate_board:', { title, columnCount: columns?.length, removeUnusedColumns: effectiveRemoveUnusedColumns });
    
    try {
        const encodingErrors: string[] = [];
        const titleError = validateUtf8Text(title || '', 'title');
        if (titleError) encodingErrors.push(titleError);
        const descriptionError = validateUtf8Text(description || '', 'description');
        if (descriptionError) encodingErrors.push(descriptionError);

        if (columns && Array.isArray(columns)) {
            for (const colDef of columns) {
                const nameError = validateUtf8Text(colDef?.name || '', 'column.name');
                if (nameError) encodingErrors.push(nameError);

                const cards = colDef?.cards;
                if (Array.isArray(cards)) {
                    for (const cardDef of cards) {
                        const headingError = validateUtf8Text(cardDef?.heading || '', 'card.heading');
                        if (headingError) encodingErrors.push(headingError);
                        const contentError = validateUtf8Text(cardDef?.content || '', 'card.content');
                        if (contentError) encodingErrors.push(contentError);
                    }
                }
            }
        }

        if (encodingErrors.length > 0) {
            return {
                tool_call_id: '',
                tool_name: 'populate_board',
                success: false,
                error: `Zeichensatz-Fehler erkannt: ${encodingErrors.join(' | ')} Bitte UTF-8 verwenden und erneut senden.`
            };
        }

        // 1. Board-Metadaten aktualisieren
        if (title) ctx.board.name = title;
        if (description) ctx.board.description = description;
        
        const createdColumns: string[] = [];
        const createdColumnMeta: Array<{ id: string; name?: string; color?: string }> = [];
        const createdCards: { column: string; heading: string }[] = [];
        const createdCardIds: string[] = [];
        const usedColumnNames: string[] = []; // Track welche Spalten genutzt werden
        
        // 2. Spalten und Karten erstellen
        if (columns && Array.isArray(columns)) {
            for (const colDef of columns) {
                if (!colDef.name) continue;
                
                const normalizedName = colDef.name.toLowerCase().trim();
                usedColumnNames.push(normalizedName);
                
                // Prüfe ob Spalte bereits existiert
                let column = ctx.board.columns.find(
                    c => c.name.toLowerCase().trim() === normalizedName
                );
                
                // Spalte erstellen falls nicht vorhanden
                if (!column) {
                    if (ctx.boardStore?.createColumn) {
                        const colId = ctx.boardStore.createColumn(colDef.name, undefined, { publish: false });
                        column = ctx.board.findColumn(colId);
                    } else {
                        const colId = BoardOperations.createColumn(ctx.board, colDef.name);
                        column = colId ? ctx.board.findColumn(colId) : undefined;
                    }
                    if (column) {
                        createdColumns.push(column.name);
                        createdColumnMeta.push({
                            id: column.id,
                            name: column.name,
                            color: column.color
                        });
                    }
                }
                
                // Karten zur Spalte hinzufügen
                let cards = colDef.cards;
                // Falls cards als String kommt, parsen
                if (typeof cards === 'string') {
                    try {
                        cards = JSON.parse(cards);
                    } catch (e) {
                        console.warn(`⚠️ cards für Spalte ${colDef.name} konnte nicht geparst werden:`, e);
                        cards = [];
                    }
                }
                
                if (column && cards && Array.isArray(cards)) {
                    for (const cardDef of cards) {
                        if (!cardDef.heading) continue;
                        const strippedContent = stripRedundantTitle(cardDef.heading, cardDef.content || '');
                        const normalizedContent = ensurePreviewMarker(strippedContent);
                        
                        if (ctx.boardStore?.createCard) {
                            const cardId = ctx.boardStore.createCard(
                                column.id,
                                cardDef.heading,
                                normalizedContent,
                                { publish: false }
                            );
                            if (cardId) createdCardIds.push(cardId);
                        } else {
                            BoardOperations.createCard(
                                ctx.board, 
                                column.id, 
                                cardDef.heading, 
                                cardDef.content || ''
                            );
                        }
                        createdCards.push({ column: column.name, heading: cardDef.heading });
                    }
                }
            }
        }
        
        // 3. Ungenutzte Spalten löschen (wenn angefordert)
        const deletedColumns: string[] = [];
        const deletedColumnIds: string[] = [];
        if (effectiveRemoveUnusedColumns && usedColumnNames.length > 0) {
            // Sammle Spalten die nicht in usedColumnNames sind
            const columnsToDelete = ctx.board.columns.filter(
                col => !usedColumnNames.includes(col.name.toLowerCase().trim())
            );
            
            for (const col of columnsToDelete) {
                console.log(`🗑️ Lösche ungenutzte Spalte: ${col.name}`);
                if (ctx.boardStore?.deleteColumn) {
                    ctx.boardStore.deleteColumn(col.id, { publish: false });
                } else {
                    BoardOperations.deleteColumn(ctx.board, col.id);
                }
                deletedColumns.push(col.name);
                deletedColumnIds.push(col.id);
            }
        }

        // 3b. Batch Column-Patch publish (reduces race/loss for maintainer boards)
        if (ctx.boardStore?.publishColumnPatchBatch) {
            await ctx.boardStore.publishColumnPatchBatch({
                columns: createdColumnMeta,
                deletedColumnIds,
                columnOrder: ctx.board.columns.map((c) => c.id),
                cardIdsToPublish: createdCardIds
            });
        }

        // 4. Board-Metadaten persistieren (inkl. Nostr)
        if ((title || description) && ctx.boardStore?.updateBoardMeta) {
            ctx.boardStore.updateBoardMeta({ 
                name: title || undefined, 
                description: description || undefined 
            });
        } else {
            ctx.triggerUpdate();
        }
        
        return {
            tool_call_id: '',
            tool_name: 'populate_board',
            success: true,
            result: {
                boardTitle: title || ctx.board.name,
                boardDescription: description || ctx.board.description,
                columnsCreated: createdColumns,
                columnsDeleted: deletedColumns,
                cardsCreated: createdCards.length,
                cardDetails: createdCards
            }
        };
    } catch (error) {
        console.error('❌ populate_board Fehler:', error);
        return {
            tool_call_id: '',
            tool_name: 'populate_board',
            success: false,
            error: `Fehler beim Befüllen des Boards: ${error}`
        };
    }
}

function executeUpdateBoard(args: any, ctx: ExecutionContext): ToolResult {
    const { name, description, tags } = args;
    
    try {
        // Nutze boardStore API wenn verfügbar (triggert automatisch Update + Nostr)
        if (ctx.boardStore?.updateBoardMeta) {
            ctx.boardStore.updateBoardMeta({ name, description, tags });
        } else {
            // Fallback: Direkte Mutation + triggerUpdate
            if (name) ctx.board.name = name;
            if (description !== undefined) ctx.board.description = description;
            if (tags) ctx.board.tags = tags;
            ctx.triggerUpdate();
        }
        
        return {
            tool_call_id: '',
            tool_name: 'update_board',
            success: true,
            result: {
                boardId: ctx.board.id,
                updatedFields: { name, description, tags }
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'update_board',
            success: false,
            error: `Fehler beim Aktualisieren des Boards: ${error}`
        };
    }
}

function executeAddColumn(args: any, ctx: ExecutionContext): ToolResult {
    const { name, color, position } = args;
    
    if (!name) {
        return {
            tool_call_id: '',
            tool_name: 'add_column',
            success: false,
            error: 'Spaltenname ist erforderlich'
        };
    }
    
    try {
        let columnId: string;
        
        // Prefer boardStore API if available (handles triggerUpdate internally)
        if (ctx.boardStore) {
            columnId = ctx.boardStore.createColumn(name, color);
        } else {
            // Fallback to BoardOperations
            columnId = BoardOperations.createColumn(ctx.board, name, color) || '';
            ctx.triggerUpdate();
        }
        
        if (!columnId) {
            return {
                tool_call_id: '',
                tool_name: 'add_column',
                success: false,
                error: 'Spalte konnte nicht erstellt werden'
            };
        }
        
        // TODO: Position handling wenn position angegeben
        
        return {
            tool_call_id: '',
            tool_name: 'add_column',
            success: true,
            result: {
                columnId,
                name,
                color: color || 'slate'
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'add_column',
            success: false,
            error: `Fehler beim Erstellen der Spalte: ${error}`
        };
    }
}

function executeUpdateColumn(args: any, ctx: ExecutionContext): ToolResult {
    // Flexible Argument-Unterstützung
    const columnIdentifier = args.column_id || args.columnId || args.columnName || args.column;
    const { name, color } = args;
    
    if (!columnIdentifier) {
        return {
            tool_call_id: '',
            tool_name: 'update_column',
            success: false,
            error: 'column_id ist erforderlich'
        };
    }
    
    const column = resolveColumn(ctx.board, columnIdentifier);
    if (!column) {
        return {
            tool_call_id: '',
            tool_name: 'update_column',
            success: false,
            error: `Spalte "${columnIdentifier}" nicht gefunden`
        };
    }
    
    try {
        const updates: any = {};
        if (name) updates.name = name;
        if (color) updates.color = color;
        
        // Prefer boardStore API (includes triggerUpdate + Nostr publishing)
        if (ctx.boardStore?.updateColumn) {
            ctx.boardStore.updateColumn(column.id, updates);
        } else {
            BoardOperations.updateColumn(ctx.board, column.id, updates);
            ctx.triggerUpdate();
        }
        
        return {
            tool_call_id: '',
            tool_name: 'update_column',
            success: true,
            result: {
                columnId: column.id,
                updatedFields: updates
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'update_column',
            success: false,
            error: `Fehler beim Aktualisieren der Spalte: ${error}`
        };
    }
}

function executeDeleteColumn(args: any, ctx: ExecutionContext): ToolResult {
    // Flexible Argument-Unterstützung
    const columnIdentifier = args.column_id || args.columnId || args.columnName || args.column;
    const moveCardsTo = args.move_cards_to || args.moveCardsTo || args.targetColumn;
    
    if (!columnIdentifier) {
        return {
            tool_call_id: '',
            tool_name: 'delete_column',
            success: false,
            error: 'column_id ist erforderlich'
        };
    }
    
    const column = resolveColumn(ctx.board, columnIdentifier);
    if (!column) {
        return {
            tool_call_id: '',
            tool_name: 'delete_column',
            success: false,
            error: `Spalte "${columnIdentifier}" nicht gefunden`
        };
    }
    
    try {
        // Wenn Karten verschoben werden sollen
        if (moveCardsTo && column.cards.length > 0) {
            const targetColumn = resolveColumn(ctx.board, moveCardsTo);
            if (!targetColumn) {
                return {
                    tool_call_id: '',
                    tool_name: 'delete_column',
                    success: false,
                    error: `Zielspalte "${moveCardsTo}" nicht gefunden`
                };
            }
            
            // Karten verschieben via boardStore API wenn verfügbar
            for (const card of column.cards) {
                if (ctx.boardStore?.moveCard) {
                    ctx.boardStore.moveCard(card.id, column.id, targetColumn.id);
                } else {
                    BoardOperations.moveCard(ctx.board, card.id, column.id, targetColumn.id);
                }
            }
        }
        
        // Prefer boardStore API (includes triggerUpdate + Nostr publishing)
        if (ctx.boardStore?.deleteColumn) {
            ctx.boardStore.deleteColumn(column.id);
        } else {
            BoardOperations.deleteColumn(ctx.board, column.id);
            ctx.triggerUpdate();
        }
        
        return {
            tool_call_id: '',
            tool_name: 'delete_column',
            success: true,
            result: {
                deletedColumnId: column.id,
                movedCardsTo: moveCardsTo || null
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'delete_column',
            success: false,
            error: `Fehler beim Löschen der Spalte: ${error}`
        };
    }
}

function executeAddCard(args: any, ctx: ExecutionContext): ToolResult {
    // Flexible Argument-Unterstützung: LLM kann verschiedene Namen verwenden
    const columnIdentifier = args.column_id || args.columnId || args.columnName || args.column;
    const title = args.title || args.heading || args.name;
    const description = args.description || args.content || args.body || args.text || '';
    const labels = args.labels || args.tags || [];
    const color = args.color;
    
    if (!columnIdentifier || !title) {
        return {
            tool_call_id: '',
            tool_name: 'add_card',
            success: false,
            error: `column_id und title sind erforderlich (erhalten: column=${columnIdentifier}, title=${title})`
        };
    }
    
    // Warnung wenn keine Beschreibung (für Debugging)
    if (!description) {
        console.warn('⚠️ add_card ohne description aufgerufen! Args:', JSON.stringify(args));
    }
    
    const titleError = validateUtf8Text(title || '', 'title');
    const descriptionError = validateUtf8Text(description || '', 'description');
    if (titleError || descriptionError) {
        return {
            tool_call_id: '',
            tool_name: 'add_card',
            success: false,
            error: `Zeichensatz-Fehler erkannt: ${[titleError, descriptionError].filter(Boolean).join(' | ')} Bitte UTF-8 verwenden und erneut senden.`
        };
    }

    // resolveColumn kann sowohl ID als auch Name auflösen
    const column = resolveColumn(ctx.board, columnIdentifier);
    if (!column) {
        return {
            tool_call_id: '',
            tool_name: 'add_card',
            success: false,
            error: `Spalte "${columnIdentifier}" nicht gefunden`
        };
    }
    
    try {
        let cardId: string;
        
        // Prefer boardStore API (includes triggerUpdate + Nostr publishing)
        const strippedDescription = stripRedundantTitle(title, description || '');
        const normalizedDescription = ensurePreviewMarker(strippedDescription);

        if (ctx.boardStore?.createCard) {
            cardId = ctx.boardStore.createCard(column.id, title, normalizedDescription);
        } else {
            cardId = BoardOperations.createCard(
                ctx.board,
                column.id,
                title,
                normalizedDescription,
                ctx.currentUserPubkey || undefined,
                ctx.currentUserName || undefined
            ) || '';
        }
        
        if (!cardId) {
            return {
                tool_call_id: '',
                tool_name: 'add_card',
                success: false,
                error: 'Karte konnte nicht erstellt werden'
            };
        }
        
        // Labels und Color setzen wenn angegeben
        if (labels || color) {
            const updates: any = {};
            if (labels) updates.labels = labels;
            if (color) updates.color = color;
            
            if (ctx.boardStore?.editCard) {
                ctx.boardStore.editCard(cardId, updates);
            } else {
                BoardOperations.updateCard(ctx.board, cardId, updates);
                ctx.triggerUpdate();
            }
        }
        
        return {
            tool_call_id: '',
            tool_name: 'add_card',
            success: true,
            result: {
                cardId,
                columnId: column.id,
                columnName: column.name,
                title,
                description: description || ''
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'add_card',
            success: false,
            error: `Fehler beim Erstellen der Karte: ${error}`
        };
    }
}

function executeUpdateCard(args: any, ctx: ExecutionContext): ToolResult {
    // Flexible Argument-Unterstützung
    const cardIdentifier = args.card_id || args.cardId || args.card;
    const title = args.title || args.heading || args.name;
    const description = args.description || args.content;
    const { labels, color } = args;
    
    if (!cardIdentifier) {
        return {
            tool_call_id: '',
            tool_name: 'update_card',
            success: false,
            error: 'card_id ist erforderlich'
        };
    }
    
    const titleError = validateUtf8Text(title || '', 'title');
    const descriptionError = validateUtf8Text(description || '', 'description');
    if (titleError || descriptionError) {
        return {
            tool_call_id: '',
            tool_name: 'update_card',
            success: false,
            error: `Zeichensatz-Fehler erkannt: ${[titleError, descriptionError].filter(Boolean).join(' | ')} Bitte UTF-8 verwenden und erneut senden.`
        };
    }

    const cardResult = resolveCard(ctx.board, cardIdentifier);
    if (!cardResult) {
        return {
            tool_call_id: '',
            tool_name: 'update_card',
            success: false,
            error: `Karte "${cardIdentifier}" nicht gefunden`
        };
    }
    
    try {
        const updates: any = {};
        if (title !== undefined) updates.heading = title;
        if (description !== undefined) updates.content = ensurePreviewMarker(description);
        if (labels !== undefined) updates.labels = labels;
        if (color !== undefined) updates.color = color;
        
        // Prefer boardStore API (includes triggerUpdate + Nostr publishing)
        if (ctx.boardStore?.editCard) {
            ctx.boardStore.editCard(cardResult.card.id, updates);
        } else {
            BoardOperations.updateCard(ctx.board, cardResult.card.id, updates);
            ctx.triggerUpdate();
        }
        
        return {
            tool_call_id: '',
            tool_name: 'update_card',
            success: true,
            result: {
                cardId: cardResult.card.id,
                updatedFields: updates
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'update_card',
            success: false,
            error: `Fehler beim Aktualisieren der Karte: ${error}`
        };
    }
}

function executeMoveCard(args: any, ctx: ExecutionContext): ToolResult {
    // Flexible Argument-Unterstützung - LLM kann verschiedene Namen verwenden
    const cardIdentifier = args.card_id || args.cardId || args.card || args.cardName || args.cardTitle || args.heading || args.title;
    const targetColumnIdentifier = args.to_column_id || args.toColumnId || args.targetColumn || args.column || args.toColumn || args.columnName || args.target || args.destination;
    const { position } = args;
    
    if (!cardIdentifier || !targetColumnIdentifier) {
        console.warn('⚠️ move_card fehlende Parameter. Erhalten:', JSON.stringify(args));
        return {
            tool_call_id: '',
            tool_name: 'move_card',
            success: false,
            error: `card_id und to_column_id sind erforderlich (erhalten: card=${cardIdentifier}, target=${targetColumnIdentifier})`
        };
    }
    
    const cardResult = resolveCard(ctx.board, cardIdentifier);
    if (!cardResult) {
        return {
            tool_call_id: '',
            tool_name: 'move_card',
            success: false,
            error: `Karte "${cardIdentifier}" nicht gefunden`
        };
    }
    
    const targetColumn = resolveColumn(ctx.board, targetColumnIdentifier);
    if (!targetColumn) {
        return {
            tool_call_id: '',
            tool_name: 'move_card',
            success: false,
            error: `Zielspalte "${targetColumnIdentifier}" nicht gefunden`
        };
    }
    
    try {
        // Prefer boardStore API (includes triggerUpdate + Nostr publishing)
        if (ctx.boardStore?.moveCard) {
            ctx.boardStore.moveCard(cardResult.card.id, cardResult.column.id, targetColumn.id);
        } else {
            BoardOperations.moveCard(
                ctx.board,
                cardResult.card.id,
                cardResult.column.id,
                targetColumn.id
            );
            ctx.triggerUpdate();
        }
        
        // TODO: Position innerhalb der Spalte wenn angegeben
        
        return {
            tool_call_id: '',
            tool_name: 'move_card',
            success: true,
            result: {
                cardId: cardResult.card.id,
                fromColumn: cardResult.column.name,
                toColumn: targetColumn.name
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'move_card',
            success: false,
            error: `Fehler beim Verschieben der Karte: ${error}`
        };
    }
}

function executeDeleteCard(args: any, ctx: ExecutionContext): ToolResult {
    // Flexible Argument-Unterstützung
    const cardIdentifier = args.card_id || args.cardId || args.card;
    
    if (!cardIdentifier) {
        return {
            tool_call_id: '',
            tool_name: 'delete_card',
            success: false,
            error: 'card_id ist erforderlich'
        };
    }
    
    const cardResult = resolveCard(ctx.board, cardIdentifier);
    if (!cardResult) {
        return {
            tool_call_id: '',
            tool_name: 'delete_card',
            success: false,
            error: `Karte "${cardIdentifier}" nicht gefunden`
        };
    }
    
    try {
        // Prefer boardStore API (includes triggerUpdate + Nostr publishing)
        // Note: boardStore.deleteCard is async, but we fire-and-forget here
        if (ctx.boardStore?.deleteCard) {
            void ctx.boardStore.deleteCard(cardResult.card.id);
        } else {
            BoardOperations.deleteCard(ctx.board, cardResult.card.id, ctx.nostrIntegration);
            ctx.triggerUpdate();
        }
        
        return {
            tool_call_id: '',
            tool_name: 'delete_card',
            success: true,
            result: {
                deletedCardId: cardResult.card.id,
                deletedFromColumn: cardResult.column.name
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'delete_card',
            success: false,
            error: `Fehler beim Löschen der Karte: ${error}`
        };
    }
}

function executeAddComment(args: any, ctx: ExecutionContext): ToolResult {
    // Flexible Argument-Unterstützung
    const cardIdentifier = args.card_id || args.cardId || args.card;
    const text = args.text || args.comment || args.content;
    
    if (!cardIdentifier || !text) {
        return {
            tool_call_id: '',
            tool_name: 'add_comment',
            success: false,
            error: 'card_id und text sind erforderlich'
        };
    }
    
    const cardResult = resolveCard(ctx.board, cardIdentifier);
    if (!cardResult) {
        return {
            tool_call_id: '',
            tool_name: 'add_comment',
            success: false,
            error: `Karte "${cardIdentifier}" nicht gefunden`
        };
    }
    
    try {
        const author = ctx.currentUserPubkey || 'anonymous';
        cardResult.card.addComment(text, author);
        ctx.triggerUpdate();
        
        return {
            tool_call_id: '',
            tool_name: 'add_comment',
            success: true,
            result: {
                cardId: cardResult.card.id,
                commentText: text,
                author: author
            }
        };
    } catch (error) {
        return {
            tool_call_id: '',
            tool_name: 'add_comment',
            success: false,
            error: `Fehler beim Hinzufügen des Kommentars: ${error}`
        };
    }
}

function executeRespond(args: any): ToolResult {
    const { message } = args;
    
    return {
        tool_call_id: '',
        tool_name: 'respond',
        success: true,
        result: {
            message: message || 'Keine Nachricht angegeben',
            isResponse: true
        }
    };
}

function executeAskClarification(args: any): ToolResult {
    const { question, options } = args;
    
    return {
        tool_call_id: '',
        tool_name: 'ask_clarification',
        success: true,
        result: {
            question: question || 'Kannst du das genauer beschreiben?',
            options: options || [],
            needsClarification: true
        }
    };
}

// ============================================================================
// OER Tool Wrappers
// ============================================================================

function inferEducationalLevel(query?: string): string | undefined {
    if (!query) return undefined;

    const q = query.toLowerCase();

    const gradeMatch = q.match(/(?:klasse|kl\.?|jahrgang|jg\.?|jgst\.?|jahrgangsstufe)\s*(\d{1,2})/);
    if (gradeMatch) {
        const grade = Number(gradeMatch[1]);
        if (!Number.isNaN(grade)) {
            if (grade >= 1 && grade <= 4) return 'Grundschule';
            if (grade >= 5 && grade <= 10) return 'Sekundarstufe';
            if (grade >= 11 && grade <= 13) return 'Oberstufe';
        }
    }

    if (q.includes('oberstufe') || q.includes('sek ii') || q.includes('sekundarstufe ii') || q.includes('sekundarstufe 2')) {
        return 'Oberstufe';
    }

    if (q.includes('grundschule') || q.includes('primarstufe')) {
        return 'Grundschule';
    }

    if (q.includes('sekundarstufe') || q.includes('sek i') || q.includes('sekundarstufe i') || q.includes('sekundarstufe 1') || q.includes('mittelstufe')) {
        return 'Sekundarstufe';
    }

    return undefined;
}

/**
 * Wrapper für search_oer Tool
 */
async function executeSearchOerTool(args: any): Promise<ToolResult> {
    const query = args.query || args.searchTerm || '';
    const inferredLevel = args.educational_level || args.educationalLevel || inferEducationalLevel(query);

    const searchArgs: SearchOerArgs = {
        query,
        source: args.source,
        sources: args.sources,
        educational_level: inferredLevel,
        limit: args.maxResults || args.limit || 10
    };
    
    const result = await executeSearchOer(searchArgs);
    
    return {
        tool_call_id: '',
        tool_name: 'search_oer',
        success: result.success,
        result: result.result,
        error: result.error
    };
}

/**
 * Wrapper für add_cards_from_oer Tool
 */
async function executeAddCardsFromOerTool(args: any, ctx: ExecutionContext): Promise<ToolResult> {
    // Map verschiedene mögliche Parameter-Namen zu unserem Interface
    const addCardsArgs: AddCardsFromOerArgs = {
        oer_ids: args.oer_ids || args.resultNumbers || args.numbers || [],
        column_name: args.column_name || args.targetColumnName || args.columnName || '',
        include_metadata: args.include_metadata ?? true
    };
    
    const result = await executeAddCardsFromOer(addCardsArgs, ctx);
    
    return {
        tool_call_id: '',
        tool_name: 'add_cards_from_oer',
        success: result.success,
        result: result.result,
        error: result.error
    };
}

/**
 * Wrapper für list_oer_sources Tool
 */
async function executeListOerSourcesTool(): Promise<ToolResult> {
    const result = await executeListOerSources({});
    
    return {
        tool_call_id: '',
        tool_name: 'list_oer_sources',
        success: result.success,
        result: result,
        error: result.error
    };
}

/**
 * Wrapper für search_oer_for_card Tool
 */
async function executeSearchOerForCardTool(args: any, ctx: ExecutionContext): Promise<ToolResult> {
    const searchArgs: SearchOerForCardArgs = {
        cardId: args.cardId || args.card_id,
        additionalTerms: args.additionalTerms || args.additional_terms,
        maxResults: args.maxResults || args.max_results || 5,
        source: args.source
    };
    
    const result = await executeSearchOerForCard(searchArgs, ctx);
    
    return {
        tool_call_id: '',
        tool_name: 'search_oer_for_card',
        success: result.success,
        result: result,
        error: result.error
    };
}

// ============================================================================
// URL Content Import Tool Wrapper
// ============================================================================

/**
 * Wrapper für import_url_content Tool
 */
async function executeImportUrlContentTool(args: any, ctx: ExecutionContext): Promise<ToolResult> {
    const importArgs: ImportUrlContentArgs = {
        url: args.url,
        structureMode: args.structureMode || args.structure_mode || 'auto',
        targetColumn: args.targetColumn || args.target_column || args.columnName,
        columnName: args.columnName || args.column_name,
        maxCardLength: args.maxCardLength || args.max_card_length || 2000
    };
    
    const result = await executeImportUrlContent(importArgs, ctx);
    
    return {
        tool_call_id: '',
        tool_name: 'import_url_content',
        success: result.success,
        result: result.result,
        error: result.error
    };
}

// ============================================================================
// Main Executor
// ============================================================================

/**
 * Liefert eine Rückfrage-Nachricht für destruktive Tool-Calls, sonst null
 */
export function describeDestructiveCall(toolName: string, args: any, board: Board): string | null {
    if (toolName === 'delete_column') {
        const ref = args?.column_id || args?.columnId || args?.columnName || args?.column;
        const column = ref ? resolveColumn(board, ref) : undefined;
        return column
            ? `Die KI möchte die Spalte "${column.name}" (${column.cards.length} Karten) löschen. Fortfahren?`
            : null;
    }
    if (toolName === 'delete_card') {
        const ref = args?.card_id || args?.cardId || args?.card;
        const found = ref ? resolveCard(board, ref) : null;
        return found ? `Die KI möchte die Karte "${found.card.heading}" löschen. Fortfahren?` : null;
    }
    if ((toolName === 'populate_board' || toolName === 'create_board') && args?.removeUnusedColumns === true) {
        const keep = Array.isArray(args.columns)
            ? args.columns.map((c: any) => String(c?.name ?? '').toLowerCase().trim())
            : null;
        const doomed = keep ? board.columns.filter(c => !keep.includes(c.name.toLowerCase().trim())) : board.columns;
        if (doomed.length === 0) return null;
        return `Die KI möchte folgende Spalten inkl. Karten löschen: ${doomed.map(c => `"${c.name}"`).join(', ')}. Fortfahren?`;
    }
    return null;
}

/**
 * Führt einen einzelnen Tool-Call aus
 */
export async function executeToolCall(
    toolCall: ToolCall,
    ctx: ExecutionContext
): Promise<ToolResult> {
    const toolName = toolCall.function.name;
    
    let args: any;
    try {
        // Versuche das JSON zu parsen
        let argsStr = toolCall.function.arguments;
        
        if (argsStr && typeof argsStr === 'string') {
            // Verwende die robuste JSON-Reparatur-Funktion
            argsStr = attemptJsonRepair(argsStr);
        }
        
        args = JSON.parse(argsStr);
    } catch (error) {
        console.error('❌ JSON parse error for tool arguments:', toolCall.function.arguments);
        return {
            tool_call_id: toolCall.id,
            tool_name: toolName,
            success: false,
            error: `Ungültige Tool-Argumente: ${error}`
        };
    }
    
    console.log(`🔧 Executing tool: ${toolName}`, args);

    const confirmMessage = describeDestructiveCall(toolName, args, ctx.board);
    if (confirmMessage && ctx.confirm && !(await ctx.confirm(confirmMessage))) {
        return {
            tool_call_id: toolCall.id,
            tool_name: toolName,
            success: false,
            error: 'Vom Nutzer abgebrochen'
        };
    }
    
    let result: ToolResult;
    
    switch (toolName) {
        case 'populate_board':
            result = await executePopulateBoard(args, ctx);
            break;
        case 'create_board':
            result = await executeCreateBoard(args, ctx);
            break;
        case 'update_board':
            result = executeUpdateBoard(args, ctx);
            break;
        case 'add_column':
            result = executeAddColumn(args, ctx);
            break;
        case 'update_column':
            result = executeUpdateColumn(args, ctx);
            break;
        case 'delete_column':
            result = executeDeleteColumn(args, ctx);
            break;
        case 'add_card':
            result = executeAddCard(args, ctx);
            break;
        case 'update_card':
            result = executeUpdateCard(args, ctx);
            break;
        case 'move_card':
            result = executeMoveCard(args, ctx);
            break;
        case 'delete_card':
            result = executeDeleteCard(args, ctx);
            break;
        case 'add_comment':
            result = executeAddComment(args, ctx);
            break;
        case 'respond':
            result = executeRespond(args);
            break;
        case 'ask_clarification':
            result = executeAskClarification(args);
            break;
        
        // OER Tools
        case 'search_oer':
            result = await executeSearchOerTool(args);
            break;
        case 'add_cards_from_oer':
            result = await executeAddCardsFromOerTool(args, ctx);
            break;
        case 'list_oer_sources':
            result = await executeListOerSourcesTool();
            break;
        case 'search_oer_for_card':
            result = await executeSearchOerForCardTool(args, ctx);
            break;
        
        // URL Content Import Tool
        case 'import_url_content':
            result = await executeImportUrlContentTool(args, ctx);
            break;
            
        default:
            result = {
                tool_call_id: toolCall.id,
                tool_name: toolName,
                success: false,
                error: `Unbekanntes Tool: ${toolName}`
            };
    }
    
    // Tool Call ID setzen
    result.tool_call_id = toolCall.id;
    
    console.log(`✅ Tool result:`, result);
    
    return result;
}

/**
 * Führt mehrere Tool-Calls aus (für Batch-Operationen)
 */
export async function executeToolCalls(
    toolCalls: ToolCall[],
    ctx: ExecutionContext
): Promise<ToolResult[]> {
    const results: ToolResult[] = [];
    
    for (const toolCall of toolCalls) {
        const result = await executeToolCall(toolCall, ctx);
        results.push(result);
        
        // Bei kritischen Fehlern abbrechen
        if (!result.success && result.error?.includes('nicht gefunden')) {
            // Weiter machen bei "nicht gefunden" - könnte sein dass eine spätere Operation das Objekt erstellt
            continue;
        }
    }
    
    return results;
}

/**
 * Generiert eine menschenlesbare Zusammenfassung der Ergebnisse
 */
export function summarizeResults(results: ToolResult[]): string {
    const successful = results.filter(r => r.success);
    const failed = results.filter(r => !r.success);
    
    const lines: string[] = [];
    
    if (successful.length > 0) {
        lines.push(`✅ ${successful.length} Aktion(en) erfolgreich:`);
        for (const r of successful) {
            switch (r.tool_name) {
                case 'add_card':
                    lines.push(`  • Karte "${r.result?.title}" in "${r.result?.columnName}" erstellt`);
                    break;
                case 'update_card':
                    lines.push(`  • Karte aktualisiert`);
                    break;
                case 'move_card':
                    lines.push(`  • Karte von "${r.result?.fromColumn}" nach "${r.result?.toColumn}" verschoben`);
                    break;
                case 'delete_card':
                    lines.push(`  • Karte gelöscht`);
                    break;
                case 'add_column':
                    lines.push(`  • Spalte "${r.result?.name}" erstellt`);
                    break;
                case 'update_column':
                    lines.push(`  • Spalte aktualisiert`);
                    break;
                case 'delete_column':
                    lines.push(`  • Spalte gelöscht`);
                    break;
                case 'add_comment':
                    lines.push(`  • Kommentar hinzugefügt`);
                    break;
                case 'respond':
                    // Reine Antwort - nicht in Summary
                    break;
                case 'ask_clarification':
                    // Rückfrage - nicht in Summary
                    break;
                case 'search_oer': {
                    // OER-Suchergebnisse anzeigen - die message ist bereits perfekt formatiert
                    const oerResult = r.result as { message?: string; results?: any[]; totalCount?: number };
                    if (oerResult?.message) {
                        // Die formatierte message direkt anzeigen
                        lines.push(`  • ${oerResult.message}`);
                    } else if (oerResult?.totalCount === 0 || oerResult?.results?.length === 0) {
                        lines.push(`  • OER-Suche: Keine Ergebnisse gefunden`);
                    } else {
                        lines.push(`  • OER-Suche: ${oerResult?.totalCount || 0} Ergebnis(se) gefunden`);
                    }
                    break;
                }
                case 'add_cards_from_oer': {
                    const addResult = r.result as { addedCards?: any[]; message?: string };
                    if (addResult?.addedCards && addResult.addedCards.length > 0) {
                        lines.push(`  • ${addResult.addedCards.length} OER-Karte(n) hinzugefügt:`);
                        for (const card of addResult.addedCards) {
                            lines.push(`    - "${card.title}" in Spalte "${card.columnName}"`);
                        }
                    } else {
                        lines.push(`  • ${addResult?.message || 'OER-Karten hinzugefügt'}`);
                    }
                    break;
                }
                case 'list_oer_sources': {
                    const sourcesResult = r.result as { sources?: any[]; message?: string };
                    if (sourcesResult?.sources && sourcesResult.sources.length > 0) {
                        lines.push(`  • ${sourcesResult.sources.length} OER-Quellen verfügbar:`);
                        for (const src of sourcesResult.sources.slice(0, 5)) {
                            lines.push(`    - ${src.name || src.id}`);
                        }
                    } else {
                        lines.push(`  • ${sourcesResult?.message || 'OER-Quellen abgerufen'}`);
                    }
                    break;
                }
                case 'search_oer_for_card': {
                    const cardResult = r.result as { message?: string; totalCount?: number };
                    lines.push(`  • ${cardResult?.message || `OER-Suche für Karte: ${cardResult?.totalCount || 0} Ergebnisse`}`);
                    break;
                }
                case 'import_url_content': {
                    const importResult = r.result as { message?: string; cardsCreated?: number; columnsCreated?: number; title?: string };
                    if (importResult) {
                        const summary = [];
                        if (importResult.title) summary.push(`"${importResult.title}"`);
                        if (importResult.cardsCreated) summary.push(`${importResult.cardsCreated} Karte(n)`);
                        if (importResult.columnsCreated) summary.push(`${importResult.columnsCreated} Spalte(n)`);
                        lines.push(`  • URL importiert: ${summary.join(', ') || importResult.message || 'Erfolgreich'}`);
                    } else {
                        lines.push(`  • URL-Import durchgeführt`);
                    }
                    break;
                }
                default:
                    lines.push(`  • ${r.tool_name} ausgeführt`);
            }
        }
    }
    
    if (failed.length > 0) {
        lines.push(`\n❌ ${failed.length} Aktion(en) fehlgeschlagen:`);
        for (const r of failed) {
            lines.push(`  • ${r.tool_name}: ${r.error}`);
        }
    }
    
    return lines.join('\n');
}
