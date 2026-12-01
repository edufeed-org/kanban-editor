import { deleteEventsOf, TEST_NSEC, TEST_PUBKEY } from './test-helpers';

// The fixture key is shared by all workers, so its events go once, after the whole run.
export default async function globalTeardown() {
  await deleteEventsOf([{ nsec: TEST_NSEC, pubkey: TEST_PUBKEY, npub: '' }]);
}
