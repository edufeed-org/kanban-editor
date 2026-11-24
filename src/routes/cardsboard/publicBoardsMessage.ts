export const NO_RELAYS_MESSAGE = 'Keine Verbindung zu Relays. Bitte prüfe deine Relay-Einstellungen.';

/** Message for an empty public-boards result: a connection problem must not read as "no content". */
export function emptyResultMessage(relays: string[], connectedCount: number): string {
	return relays.length === 0 || connectedCount === 0
		? NO_RELAYS_MESSAGE
		: 'Keine Boards in den Relays gefunden';
}
