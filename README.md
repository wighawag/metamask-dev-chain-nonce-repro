# MetaMask signs a stale nonce after a local dev chain restarts

A minimal reproduction: one static page, a local [anvil](https://getfoundry.sh/anvil) node, and MetaMask. No framework, no app code.

## The problem

Local development nodes (anvil, Hardhat) restart as a brand new chain under the same chain id (31337): every account's nonce is back at 0 and the genesis block (block 0's hash) is different. MetaMask does not notice. It keeps the nonce it derived from its own transaction history for that chain id, so the first transaction after the restart is signed with a nonce the new chain has not reached:

- on anvil the transaction is queued and never mines;
- on Hardhat it is rejected (MetaMask shows "Transaction 2 failed", seen by hand on 2026-11-30 with a Hardhat node).

When the new chain has no block yet (measured: a restart from block 2), MetaMask sometimes fails even earlier (about half of the runs): its block tracker keeps the old chain's latest block, so the requests it makes to prepare the transaction ask for a block the new chain does not have (anvil answers `BlockOutOfRangeError: block height is 0 but requested was 2`) and the send fails with "Internal JSON-RPC error".

The only remedy today is manual, after something got stuck: Settings, Developer tools, "Delete activity and nonce data" (called "Clear activity tab data" in older releases). It works (measured below), but the user has to know to do it, for every account they used, after every restart.

## Measured

On 2026-12-04, with anvil 1.10.1, MetaMask driven headless by [dappwright](https://github.com/TenKeyLabs/dappwright) 2.13.20 (Playwright 1.62.1, Chromium), two transactions mined before the restart:

| MetaMask | network added by | blocks on the new chain before the send | first send after the restart |
| --- | --- | --- | --- |
| 13.60.0 (latest) | the user, in MetaMask | 5 | signed with nonce 2, node expects 0: never mines |
| 13.60.0 | the site (`wallet_addEthereumChain`) | 5 | signed with nonce 2: never mines |
| 13.60.0 | the user | 0 | "Internal JSON-RPC error" (requests pinned to block 2) in about half of the runs, signed with nonce 2 in the others |
| 13.56.0 | the user | 5 | signed with nonce 2: never mines |
| 13.56.0 | the site | 5 | signed with nonce 2: never mines |
| 13.60.0, one send before | the user | 5 | signed with nonce 1: never mines |

Meanwhile MetaMask's own `eth_getTransactionCount(account, "pending")`, asked by the page right after, answers 0, 1 or 2 depending on the run (sometimes the node's value, sometimes its own); either way it does not sign with the node's nonce.

After "Delete activity and nonce data" (Settings, Developer tools), on 13.60.0 with the network added by the user or by the site, with or without blocks on the new chain: the next send is signed with nonce 0 and mines, and the one after it with nonce 1. Note that on anvil the stale transaction stays queued in the node and mines as soon as the account reaches its nonce; on Hardhat it was rejected outright.

When the page passes the node's nonce itself in `eth_sendTransaction` (`PAGE_NONCE=1`), MetaMask signs with it and the transaction mines. So a dapp can work around it; the wallet's own nonce is the problem.

## Also: reads through MetaMask answer from the old chain

The same restart also leaves MetaMask answering READS from what it cached for the old chain. `cached-reads.spec.ts` asks MetaMask and the node the same questions (block 0's hash through `"earliest"` and `"0x0"`, the latest block, the account's nonce at `"pending"` and `"latest"` with the address lowercase and checksummed) before the restart, right after it, 5 s and 30 s later, and after "Delete activity and nonce data". Measured on 13.60.0 (and 13.56.0) on 2026-12-05:

- **Block 0's hash** (`eth_getBlockByNumber("earliest")` and `("0x0")`): MetaMask keeps answering the OLD chain's genesis hash, most likely for as long as its latest block is still the old chain's. With no block mined since the restart it usually does not catch up (still the old hash 30 to 60 s later in 4 of 5 runs; the fifth answered the new hash at once); with 5 blocks mined (more than the old chain had) it answered the new hash at once in 5 runs and only after 30 s in the sixth. So a dapp cannot reliably detect the reset through the wallet: it has to ask the node directly. "Delete activity and nonce data" does not refresh it.
- **The latest block** (`eth_blockNumber`): stays at the old chain's height. With no block mined it was still `0x2` on a chain at 0 after 60 s; with 5 blocks mined it moved to `0x5` within 30 s.
- **The nonce at `"latest"`**: in the runs where the old account had a higher nonce, MetaMask answered the old chain's value (`0x1` on a chain at 0) right after the restart and 5 s later, and the node's value once its latest block had moved on.
- **The nonce at `"pending"`**: a JavaScript number, not a hex string as JSON-RPC requires, in every run, before and after the restart and after the remedy ([#5845](https://github.com/MetaMask/metamask-extension/issues/5845), [#19183](https://github.com/MetaMask/metamask-extension/issues/19183), both closed by the stale bot; the fix, [#14822](https://github.com/MetaMask/metamask-extension/pull/14822), has been an open draft since 2022, locked to comments). For `"latest"` it returns a hex string, and MetaMask's own API documentation specifies hex for both. Its value after the restart was 0, 1 or 2 depending on the run, so not reliably the node's 0, and it kept it for as long as measured (up to 60 s) until "Delete activity and nonce data" made it 0.
- **The address's case** (#19183's second point): no difference in any run; lowercase and checksummed got the same answers.

The test states the expected behaviour (30 s after the restart, every read through MetaMask has the node's value), so it fails today; the number type is logged but not part of the verdict, since it is not about the restart. It runs twice, with 0 and with 5 blocks mined after the restart (`MINE_AFTER_RESTART` picks one), `SETTLE_MS` sets the 30 s (5000 at least).

## Expected

MetaMask detects that the chain behind the network was reset and resynchronises from the node. The genesis hash changes on every such restart while the chain id does not: keying the locally tracked nonce and activity by (chain id, genesis hash), or checking block 0's hash when the RPC reconnects or when the latest block goes backwards, would detect it.

## Reproduce by hand

Requirements: [Foundry](https://getfoundry.sh) (for `anvil`), Node.js 20+, Chrome with MetaMask.

1. `anvil --chain-id 31337` (in its own terminal; it listens on http://127.0.0.1:8545).
2. `node serve.mjs`, then open http://127.0.0.1:3000/.
3. In MetaMask, import anvil's account 0 (private key `0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80`) and add a network: name "Local dev chain", RPC URL http://127.0.0.1:8545, chain id 31337, symbol ETH. Switch to it.
4. On the page: "1. Connect", then "2. Add and switch to the dev chain" (it only confirms the chain), then "3. Send 1 wei" twice, approving each. The log shows "signed nonce 0", "mined", then "signed nonce 1", "mined".
5. Stop anvil (Ctrl-C) and start it again with the same command. Then mine a few blocks, as a deploy script would: `curl -s -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"anvil_mine","params":["0x5"]}' http://127.0.0.1:8545`.
6. "3. Send 1 wei" again and approve. The log shows `signed nonce 2  <-- STALE NONCE` and `NOT MINED after 5 s`. "Compare nonces" shows the node's nonce (0) beside the one MetaMask reports.
7. The manual remedy: in MetaMask, Settings, Developer tools, "Delete activity and nonce data", Delete. "3. Send 1 wei" again: `signed nonce 0`, `mined`.

Without the mining in step 5, step 6 may fail with "Internal JSON-RPC error" instead.

## Reproduce automatically

```sh
npm install
npx playwright install chromium
npm test
```

`npm test` runs both specs (`cached-reads.spec.ts` twice), `npx playwright test repro` or `npx playwright test cached-reads` one of them. `repro.spec.ts` states the expected behaviour, so it FAILS while the bug is there (and passes once MetaMask resynchronises). Before its verdict it also applies the manual remedy and logs the two sends after it. It starts and restarts anvil itself (`anvil` on PATH, or `ANVIL=/path/to/anvil`). Options, as environment variables:

- `METAMASK_VERSION` (default `13.60.0`; dappwright 2.13.20 recommends 13.56.0 and prints a warning for a newer one)
- `ADDED_BY=wallet` (default: the user adds the network in MetaMask) or `site` (`wallet_addEthereumChain`; MetaMask 13.55+ then needs the site's account granted again before a send, [MetaMask/metamask-extension#47773](https://github.com/MetaMask/metamask-extension/issues/47773), which the test does)
- `SENDS_BEFORE` (default 2), `MINE_AFTER_RESTART` (default 5 for `repro.spec.ts`), `WAIT_AFTER_RESTART_MS` (default 5000), `SETTLE_MS` (default 30000, `cached-reads.spec.ts`)
- `PAGE_NONCE=1`: the page passes the node's nonce itself (`repro.spec.ts` then passes)
- `NODE_PORT` (default 8545), `PAGE_PORT` (default 3000), `HEADED=1`

## Files

- `index.html`: the page. It talks to MetaMask through `window.ethereum` and to the node directly, to show what the node expects beside what MetaMask signed.
- `serve.mjs`: serves the page, no dependencies.
- `repro.spec.ts`: the stale nonce; `cached-reads.spec.ts`: the reads; `harness.ts`: what both share (anvil, MetaMask through dappwright, the page); `playwright.config.ts`.
