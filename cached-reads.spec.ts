import {test, expect, type Page} from '@playwright/test';
import {
	METAMASK_VERSION,
	env,
	SENDS_BEFORE,
	deleteActivityAndNonceData,
	restartChain,
	rpc,
	send,
	setUp,
	stopAnvil,
} from './harness.ts';

// Reads through MetaMask after the dev chain restarts on the same chain id:
// does MetaMask answer from what it cached for the old chain? The reads a dapp
// would use to notice the reset (block 0's hash, through "earliest" or "0x0")
// and the nonce (MetaMask/metamask-extension#19183: a number instead of a hex
// string, and a cached answer or not depending on the address's case).
//
// The test states the EXPECTED behaviour, so it fails while MetaMask answers
// from the old chain: a while after the restart, every read through MetaMask
// has the node's value.

// anvil's account 0, checksummed, as a dapp often has it
const CHECKSUMMED = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const LOWERCASE = CHECKSUMMED.toLowerCase();
// How long after the restart the reads are expected to have caught up.
const SETTLE_MS = Math.max(5_000, Number(env.SETTLE_MS || 30_000));
// Blocks mined on the new chain right after the restart: none (a dev chain
// just restarted, still below the old chain's height of SENDS_BEFORE), and
// more than the old chain had (after a deploy). Overridden by MINE_AFTER_RESTART.
const MINED = env.MINE_AFTER_RESTART !== undefined ? [Number(env.MINE_AFTER_RESTART)] : [0, 5];

type Reads = Record<string, unknown>;

/** The same reads, through MetaMask (window.ethereum) or straight from the node. */
async function reads(page: Page, through: 'wallet' | 'node'): Promise<Reads> {
	const calls: [string, string, unknown[]][] = [
		['block 0 hash ("earliest")', 'eth_getBlockByNumber', ['earliest', false]],
		['block 0 hash ("0x0")', 'eth_getBlockByNumber', ['0x0', false]],
		['latest block', 'eth_blockNumber', []],
		['nonce, pending, lowercase', 'eth_getTransactionCount', [LOWERCASE, 'pending']],
		['nonce, pending, checksummed', 'eth_getTransactionCount', [CHECKSUMMED, 'pending']],
		['nonce, latest, lowercase', 'eth_getTransactionCount', [LOWERCASE, 'latest']],
		['nonce, latest, checksummed', 'eth_getTransactionCount', [CHECKSUMMED, 'latest']],
	];
	const result: Reads = {};
	for (const [label, method, params] of calls) {
		const value =
			through === 'node'
				? await rpc(method, params).catch((e) => `error: ${String(e).slice(0, 120)}`)
				: await page.evaluate(
						({method, params}) =>
							(window as any).ethereum
								.request({method, params})
								.catch((e: any) => `error: ${String(e?.message ?? e).slice(0, 120)}`),
						{method, params},
					);
		result[label] = value && typeof value === 'object' && 'hash' in value ? (value as any).hash : value;
	}
	return result;
}

/**
 * One line per read: the wallet's answer, flagged where its VALUE differs from
 * the node's (a problem), and where it is not a hex string as JSON-RPC requires
 * (a number, MetaMask/metamask-extension#5845 and #19183; only logged).
 */
function compare(wallet: Reads, node: Reads): {lines: string[]; problems: string[]} {
	const lines: string[] = [];
	const problems: string[] = [];
	for (const key of Object.keys(node)) {
		const w = wallet[key];
		const n = node[key];
		const numeric = typeof n === 'string' && /^0x[0-9a-f]+$/i.test(n) && n.length <= 18;
		const sameValue = numeric ? Number(w) === Number(n) : w === n;
		const notHex = typeof w !== 'string';
		const flags = [];
		if (!sameValue) {
			flags.push(`<-- DIFFERS, node ${JSON.stringify(n)}`);
			problems.push(`${key}: wallet ${JSON.stringify(w)}, node ${JSON.stringify(n)}`);
		}
		// logged, not part of the verdict: it is not about the restart
		if (notHex) flags.push(`<-- NOT A HEX STRING (${typeof w})`);
		lines.push(`  ${key}: wallet ${JSON.stringify(w)}${flags.length ? '  ' + flags.join(' ') : ''}`);
	}
	return {lines, problems};
}

async function report(page: Page, when: string) {
	const {lines, problems} = compare(await reads(page, 'wallet'), await reads(page, 'node'));
	console.log(`${when}:\n${lines.join('\n')}`);
	return problems;
}

test.afterEach(async () => {
	await stopAnvil();
});

for (const mined of MINED) {
	test(`MetaMask ${METAMASK_VERSION}: reads through MetaMask follow the node after the dev chain restarts on the same chain id (${mined} blocks mined since)`, async () => {
		test.setTimeout(300_000);
		const {wallet, context, page} = await setUp();
		try {
			for (let i = 1; i <= SENDS_BEFORE; i++) await send(page, context);
			await report(page, 'before the restart');

			await restartChain(mined);
			await report(page, 'right after the restart');
			await page.waitForTimeout(5_000);
			await report(page, '5 s after');
			await page.waitForTimeout(SETTLE_MS - 5_000);
			const problems = await report(page, `${SETTLE_MS / 1000} s after`);

			// Reported only: does MetaMask's manual remedy also clear these?
			try {
				await deleteActivityAndNonceData(wallet);
				await page.waitForTimeout(2_000);
				await report(page, 'after "Delete activity and nonce data"');
			} catch (e) {
				console.log(`the manual remedy could not be applied: ${String(e).split('\n')[0]}`);
			}

			expect(problems, `${SETTLE_MS / 1000} s after the restart, reads through MetaMask that are not the node's answer`).toEqual([]);
		} finally {
			await context.close();
		}
	});
}
