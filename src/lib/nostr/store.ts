import { EventStore } from 'applesauce-core';
import { verifyEvent } from 'nostr-tools';

/** The one event store: checks signatures, dedupes, keeps the newest replaceable version. */
export const eventStore = new EventStore();
eventStore.verifyEvent = (event) => {
	try {
		return verifyEvent(event);
	} catch {
		return false; // a relay can send what is not an event at all
	}
};
