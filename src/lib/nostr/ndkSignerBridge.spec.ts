import { describe, it, expect } from 'vitest';
import NDK, { NDKPrivateKeySigner } from '@nostr-dev-kit/ndk';
import { verifyEvent } from 'nostr-tools';
import { ndkSignerBridge } from './ndkSignerBridge';

describe('ndkSignerBridge', () => {
	it('mirrors pubkey and signs like the NDK signer', async () => {
		const ndkSigner = NDKPrivateKeySigner.generate();
		const bridge = ndkSignerBridge(ndkSigner, new NDK());
		const pubkey = (await ndkSigner.user()).pubkey;
		expect(await bridge.getPublicKey()).toBe(pubkey);
		const ev = await bridge.signEvent({ kind: 1, created_at: 1, tags: [], content: 'hi' });
		expect(ev.pubkey).toBe(pubkey);
		expect(verifyEvent(ev)).toBe(true);
	});
});
