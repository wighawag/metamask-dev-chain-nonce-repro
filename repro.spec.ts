import {test, expect} from '@playwright/test';
import {
	METAMASK_VERSION,
	SENDS_BEFORE,
	WAIT_AFTER_RESTART_MS,
	compareNonces,
	deleteActivityAndNonceData,
	restartChain,
	send,
	setUp,
	stopAnvil,
} from './harness.ts';

// MetaMask signs a stale nonce after a local dev chain restarts on the same
// chain id.
//
// The test states the EXPECTED behaviour, so it fails while the bug is there:
// after the restart, the next transaction should be signed with the new
// chain's nonce (0) and mine.

test.afterEach(async () => {
	await stopAnvil();
});

test(`MetaMask ${METAMASK_VERSION}: the first send after the dev chain restarts on the same chain id uses the new chain's nonce`, async () => {
	test.setTimeout(240_000);
	const {wallet, context, page} = await setUp();
	try {
		for (let i = 1; i <= SENDS_BEFORE; i++) {
			console.log(`before the restart, send ${i}: ${await send(page, context)}`);
		}
		await restartChain();
		await page.waitForTimeout(WAIT_AFTER_RESTART_MS);

		const after = await send(page, context);
		console.log(`after the restart: ${after}`);
		console.log(`compare nonces: ${await compareNonces(page)}`);
		// What the manual remedy does: delete MetaMask's activity and nonce data,
		// then send again. Reported only: a change in MetaMask's settings UI
		// must not hide the verdict below.
		try {
			await deleteActivityAndNonceData(wallet);
			console.log(`after "Delete activity and nonce data": ${await send(page, context)}`);
			console.log(`and the send after that: ${await send(page, context)}`);
		} catch (e) {
			console.log(`the manual remedy could not be applied: ${String(e).split('\n')[0]}`);
		}

		expect(after, "the send after the restart should be signed with the new chain's nonce and mine").toMatch(
			/signed nonce 0\b.*mined/,
		);
	} finally {
		await context.close();
	}
});
