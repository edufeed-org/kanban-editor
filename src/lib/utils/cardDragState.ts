// Columns listen for this window event to show their empty-drop hint while any card drag runs.
export function broadcastCardDragState(isActive: boolean, sourceColumnId?: string): void {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(
		new CustomEvent('kanbanCardDragState', {
			detail: { isActive, sourceColumnId },
			bubbles: true,
			composed: true
		})
	);
}
