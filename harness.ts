import {expect, type BrowserContext, type Page} from '@playwright/test';
import {bootstrap, type Dappwright} from '@tenkeylabs/dappwright';
import {spawn, type ChildProcess} from 'node:child_process';

// What both tests share: anvil started and restarted on chain id 31337, the
// page served by serve.mjs, and MetaMask driven by dappwright, headless.

export const env = process.env;
export const METAMASK_VERSION = env.METAMASK_VERSION || '13.60.0';
export const ANVIL = env.ANVIL || 'anvil';
export const NODE_PORT = Number(env.NODE_PORT || 8545);
export const PAGE_PORT = Number(env.PAGE_PORT || 3000);
export const RPC = `http://127.0.0.1:${NODE_PORT}`;
export const CHAIN_ID = 31337;
export const SEED = 'test test test test test test test test test test test junk';
// Who adds the dev chain to MetaMask: the user, in MetaMask's settings
// ("wallet", the default), or the site through wallet_addEthereumChain ("site").
export const ADDED_BY = env.ADDED_BY || 'wallet';
if (!['wallet', 'site'].includes(ADDED_BY)) throw new Error(`ADDED_BY is "wallet" or "site", got "${ADDED_BY}"`);
// How many transactions mine before the restart.
export const SENDS_BEFORE = Number(env.SENDS_BEFORE || 2);
// How long the user waits after the restart before sending again.
export const WAIT_AFTER_RESTART_MS = Number(env.WAIT_AFTER_RESTART_MS || 5000);
// Blocks mined on the new chain right after the restart, as a deploy script
// would. With none (measured: a restart from block 2), MetaMask pins its
// requests to the old chain's latest block, which the new chain does not have,
// and the send fails earlier ("Internal JSON-RPC error"; the node answers
// "BlockOutOfRangeError").
export const MINE_AFTER_RESTART = Number(env.MINE_AFTER_RESTART ?? 5);
// Set to have the page pass the node's nonce in eth_sendTransaction itself.
export const PAGE_NONCE = env.PAGE_NONCE === '1';

let anvil: ChildProcess | undefined;

/**
 * MetaMask's manual remedy: Settings, Developer tools, "Delete activity and
 * nonce data" (it acts on the current account and network, in MetaMask's own
 * window). Called "Clear activity tab data" in older releases.
 */
export async function deleteActivityAndNonceData(wallet: Dappwright) {
	const home = wallet.page;
	await home.goto(home.url().split('#')[0] + '#/settings/developer-tools');
	await home.getByText('Delete activity and nonce data').first().click();
	await home.getByRole('button', {name: /^delete$/i}).click();
	await home.waitForTimeout(1_000);
}

export async function rpc(method: string, params: unknown[] = []): Promise<any> {
	const res = await fetch(RPC, {
		method: 'POST',
		headers: {'content-type': 'application/json'},
		body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
	});
	const body = await res.json();
	if (body.error) throw new Error(JSON.stringify(body.error));
	return body.result;
}

/** A fresh anvil: chain id 31337, every nonce at 0, a new genesis hash. */
export async function startAnvil() {
	if (await rpc('eth_chainId').then(() => true, () => false)) {
		throw new Error(`port ${NODE_PORT} is already in use: stop the node there, or set NODE_PORT`);
	}
	anvil = spawn(ANVIL, ['--port', String(NODE_PORT), '--chain-id', String(CHAIN_ID), '--silent'], {
		stdio: 'inherit',
		detached: true,
	});
	await expect.poll(() => rpc('eth_chainId').catch(() => null), {timeout: 20_000}).toBe('0x7a69');
}

export async function stopAnvil() {
	if (!anvil?.pid || anvil.exitCode !== null || anvil.signalCode !== null) return;
	const exited = new Promise((r) => anvil!.once('exit', r));
	process.kill(-anvil.pid, 'SIGTERM');
	await exited;
	anvil = undefined;
}

export const NOTIFICATION = /\/notification\.html/;

/** Approve MetaMask's current request (connect, add network, transaction). */
export async function confirmInWallet(context: BrowserContext, timeout = 30_000) {
	const popup =
		context.pages().find((p) => !p.isClosed() && NOTIFICATION.test(p.url())) ??
		(await context.waitForEvent('page', {predicate: (p) => NOTIFICATION.test(p.url()), timeout}));
	await popup.waitForLoadState();
	const button = popup
		.getByTestId('confirm-footer-button')
		.or(popup.getByTestId('confirm-btn'))
		.or(popup.getByTestId('confirmation-submit-button'))
		.or(popup.getByTestId('page-container-footer-next'))
		.or(popup.getByRole('button', {name: /^(confirm|connect|approve)$/i}))
		.first();
	await button.waitFor({state: 'visible', timeout});
	await button.click();
	// MetaMask closes its window once nothing else is waiting
	await popup.waitForEvent('close', {timeout: 5_000}).catch(() => {});
}

/** The page's "Compare nonces": the node's nonce beside the wallet's answer. */
export async function compareNonces(page: Page) {
	const result = /^(node nonce|error)/;
	const count = async () => (await logLines(page)).filter((l) => result.test(l)).length;
	const before = await count();
	await page.click('#check');
	await expect.poll(count, {timeout: 30_000}).toBe(before + 1);
	return (await logLines(page)).filter((l) => result.test(l)).pop();
}

export const logLines = async (page: Page) => (await page.locator('#log').innerText()).split('\n');

export async function waitForLog(page: Page, pattern: RegExp, timeout = 60_000) {
	await expect.poll(async () => (await logLines(page)).some((l) => pattern.test(l)), {timeout}).toBe(true);
}

/** Click the page's send, approve it, and return what the page measured. */
export async function send(page: Page, context: BrowserContext) {
	const outcome = /^(mined|NOT MINED|error)/;
	const outcomes = async () => (await logLines(page)).filter((l) => outcome.test(l)).length;
	const before = await outcomes();
	const linesBefore = (await logLines(page)).length;
	await page.click('#send');
	// MetaMask may fail the request before it ever shows a confirmation
	const isPopup = (p: Page) => !p.isClosed() && NOTIFICATION.test(p.url());
	await expect
		.poll(async () => context.pages().some(isPopup) || (await outcomes()) > before, {timeout: 30_000})
		.toBe(true);
	if (context.pages().some(isPopup)) await confirmInWallet(context);
	await expect.poll(outcomes, {timeout: 60_000}).toBe(before + 1);
	return (await logLines(page))
		.slice(linesBefore - 1)
		.filter((l) => /^sent|^error/.test(l) || outcome.test(l))
		.join(' | ');
}

/**
 * Start anvil, a MetaMask with the dev network (added as ADDED_BY says), and
 * the page connected to it. The caller closes `context`.
 */
export async function setUp(): Promise<{wallet: Dappwright; context: BrowserContext; page: Page}> {
	await startAnvil();
	const [wallet, , context] = await bootstrap('', {
		wallet: 'metamask',
		version: METAMASK_VERSION,
		seed: SEED,
		headless: env.HEADED !== '1',
	});
	try {
		return await connect(wallet, context);
	} catch (e) {
		await context.close();
		throw e;
	}
}

async function connect(wallet: Dappwright, context: BrowserContext) {
	if (ADDED_BY === 'wallet') {
		await wallet.addNetwork({networkName: 'Local dev chain', rpc: RPC, chainId: CHAIN_ID, symbol: 'ETH'});
		await wallet.switchNetwork('Local dev chain');
	}
	const page = await context.newPage();
	page.on('console', (m) => {
		if (!/ObjectMultiplex|MaxListeners|RPC Error/.test(m.text())) console.log(`[page] ${m.text().slice(0, 300)}`);
	});
	await page.goto(`http://127.0.0.1:${PAGE_PORT}/?rpc=${encodeURIComponent(RPC)}${PAGE_NONCE ? '&nonce=node' : ''}`);
	await page.click('#connect');
	await wallet.approve();
	await waitForLog(page, /^connected/);
	await page.click('#add');
	if (ADDED_BY === 'site') {
		// add, then switch (MetaMask may fold them into one prompt)
		await confirmInWallet(context);
		await confirmInWallet(context, 5_000).catch(() => {});
	}
	await waitForLog(page, /^wallet on chain 31337/);
	if (ADDED_BY === 'site') {
		// MetaMask 13.55+ refuses sends on a network the site added until the
		// site's account is granted again (MetaMask/metamask-extension#47773).
		await page.click('#grant');
		await confirmInWallet(context);
		await waitForLog(page, /^granted again/);
	}
	return {wallet, context, page};
}

/** Restart the dev chain: a fresh anvil on the same id, then `mine` blocks. */
export async function restartChain(mine = MINE_AFTER_RESTART) {
	const genesisBefore = (await rpc('eth_getBlockByNumber', ['0x0', false])).hash;
	await stopAnvil();
	await startAnvil();
	expect((await rpc('eth_getBlockByNumber', ['0x0', false])).hash, 'a new chain').not.toBe(genesisBefore);
	if (mine > 0) await rpc('anvil_mine', ['0x' + mine.toString(16)]);
}
