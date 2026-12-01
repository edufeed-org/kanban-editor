import type { CardItem, Column } from './types';

/**
 * Store payload for a card drop into one column: the dropped column gets the dropped items, every other
 * column the store's CURRENT cards. A local copy of the other columns may be stale (a move from the Inbox
 * menu, a remote editor or the keyboard) and would move those cards back.
 * A card in `newItems` is taken out of the other columns (cross-column drag, either finalize order);
 * ids the store does not know (deleted meanwhile) are dropped so the sync does not abort.
 */
export function buildDropPayload(storeColumns: Column[], columnId: string, newItems: CardItem[]): Column[] {
	const known = new Set(storeColumns.flatMap((c) => c.items.map((i) => String(i.id))));
	const dropped = newItems.filter((i) => known.has(String(i.id)));
	const droppedIds = new Set(dropped.map((i) => String(i.id)));
	return storeColumns.map((col) =>
		col.id === columnId
			? { ...col, items: dropped }
			: { ...col, items: col.items.filter((i) => !droppedIds.has(String(i.id))) }
	);
}
