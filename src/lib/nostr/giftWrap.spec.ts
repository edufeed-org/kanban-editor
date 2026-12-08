import { describe, it, expect, afterEach } from 'vitest';
import { PrivateKeySigner } from 'applesauce-signers';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';
import { setSigner } from './signer.svelte';
import { giftWrap, unwrap } from './giftWrap';

const rumor = { kind: 30305, created_at: 1_800_000_000, tags: [['a', '30301:x:b']], content: '{"secret":"Geheimnis"}' };

describe('NIP-59 gift wrap', () => {
	afterEach(() => setSigner(null));

	it('the recipient opens it and sees the real sender; the outside shows neither sender nor content', async () => {
		const sender = generateSecretKey();
		const recipient = generateSecretKey();
		setSigner(new PrivateKeySigner(sender));
		const wrap = await giftWrap(rumor, getPublicKey(recipient), [['kanban-key']]);

		expect(wrap.kind).toBe(1059);
		expect(wrap.pubkey).not.toBe(getPublicKey(sender));
		expect(wrap.tags).toEqual([['p', getPublicKey(recipient)], ['kanban-key']]);
		expect(JSON.stringify(wrap)).not.toContain('Geheimnis');

		setSigner(new PrivateKeySigner(recipient));
		const opened = await unwrap(wrap);
		expect(opened?.pubkey).toBe(getPublicKey(sender));
		expect(opened?.content).toBe(rumor.content);
		expect(opened?.tags).toEqual(rumor.tags);
	});

	it('someone else cannot open it', async () => {
		setSigner(new PrivateKeySigner(generateSecretKey()));
		const wrap = await giftWrap(rumor, getPublicKey(generateSecretKey()));
		setSigner(new PrivateKeySigner(generateSecretKey()));
		expect(await unwrap(wrap)).toBeNull();
	});

	it('a rumor claiming another author than the seal signer is rejected', async () => {
		const forger = generateSecretKey();
		const recipient = generateSecretKey();
		const victim = getPublicKey(generateSecretKey());
		// forger signs a seal whose rumor claims to come from `victim`
		const sealContent = nip44.encrypt(JSON.stringify({ ...rumor, pubkey: victim }), nip44.getConversationKey(forger, getPublicKey(recipient)));
		const seal = finalizeEvent({ kind: 13, created_at: 1, tags: [], content: sealContent }, forger);
		const eph = generateSecretKey();
		const wrap = finalizeEvent(
			{ kind: 1059, created_at: 1, tags: [['p', getPublicKey(recipient)]], content: nip44.encrypt(JSON.stringify(seal), nip44.getConversationKey(eph, getPublicKey(recipient))) },
			eph
		);
		setSigner(new PrivateKeySigner(recipient));
		expect(await unwrap(wrap)).toBeNull();
	});
});
