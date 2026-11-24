import type { ISigner } from 'applesauce-signers';
import type { EventTemplate, NostrEvent } from 'nostr-tools';

let signer = $state<ISigner | null>(null);

export const currentSigner = (): ISigner | null => signer;
export const setSigner = (s: ISigner | null): void => {
	signer = s;
};

export async function sign(t: EventTemplate): Promise<NostrEvent> {
	if (!signer) throw new Error('Nicht angemeldet');
	return signer.signEvent(t);
}
