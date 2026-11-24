// Temporary: mirrors an NDK signer as an applesauce ISigner. Deleted with NDK.
import NDK, { NDKEvent, type NDKSigner } from '@nostr-dev-kit/ndk';
import type { ISigner } from 'applesauce-signers';

export function ndkSignerBridge(s: NDKSigner, ndk: NDK): ISigner {
	return {
		getPublicKey: async () => (await s.user()).pubkey,
		signEvent: async (t) => {
			const ev = new NDKEvent(ndk, t);
			await ev.sign(s);
			return ev.rawEvent() as Awaited<ReturnType<ISigner['signEvent']>>;
		}
	};
}
