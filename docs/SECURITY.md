# Security

Author self-review scope (first written at v1.1.8 and extended at v1.1.9; written by the project author with AI assistance in-session; **not** an independent external audit): signature validation, replay protection, sender
recovery, payer authorization, nonce management, transaction encoding,
integer handling, RPC trust assumptions, quota accounting, concurrency,
error handling, and secret exposure. Severity guide: Critical = fund/quota
loss or key compromise in normal use; High = incorrect broadcast/attribution
reachable by an RPC peer or race; Medium = degraded safety margin; Low =
robustness/cosmetic.

## Findings register (v1.1.9 author self-review, same scope and limits as above)

These were found while building v1.1.9's tests and fixed in the same release.
Each has a regression test in `tests/`.

| ID | Severity | Affected | Finding | Fix | Regression test |
|----|----------|----------|---------|-----|-----------------|
| SEC-11 | Medium | `src/verify/historical.ts` (fixed) | Finance totals were summed from the fees that were available: one missing fee shrank the total, which then compared as `FAIL` against the record. Missing data acted like zero. | A total is reported only when every transaction contributed; otherwise it is unknown and the assertion is `INCONCLUSIVE` (exit `2`). | `tests/historical-replay.test.ts` (missing receipt scenario) |
| SEC-12 | Medium | `src/diagnostics/feeAttribution.ts` (fixed) | The "quota unchanged ⇒ sponsor declined" rule fired even when the sender was observed to have paid nothing, labelling a transaction `SPONSOR_DECLINED_SENDER_PAID` although the sender paid `0`. | The rule now requires that the sender was not seen to pay zero; such evidence is `UNRESOLVED` or rests on the sender observation alone. | `tests/evidence-confidence.test.ts` ("a sender who paid nothing is never reported as having paid") |
| SEC-13 | Medium | `src/verify/runner.ts`, `report.ts` (fixed) | The proof document contained hard-coded success sentences, printed not-run values as `0`, `NONE` or `BLOCKED`, and reported a transport failure after a broadcast as `FAIL`. | Every sentence is generated from the cases' structured results; not-run values are `UNKNOWN` / `NOT_EXECUTED` / `NOT OBSERVED`; a failure without a node answer is `INCONCLUSIVE`. | `tests/verification-integrity.test.ts`, `tests/cli.test.ts` |
| SEC-14 | Low | `src/verify/evidence.ts` (fixed) | Offline replay matched recorded calls by exact JSON, so a checksum-cased address was not found for a lower-case caller and the observation silently became "unavailable". | Addresses are folded to lower case on both sides of the lookup. | `tests/evidence-confidence.test.ts` ("whatever the case of its addresses") |
| SEC-15 | Low | `src/verify/historical.ts` (fixed) | An unreachable RPC yielded `FAIL`. Error text could repeat an RPC URL, whose path may carry an API key. | Unreachable or another chain id → `ERROR` (exit `3`) before anything is compared; only the scheme and host of an RPC URL are printed. | `tests/historical-replay.test.ts`, `tests/cli.test.ts` |
| SEC-16 | Low | `src/guard/guardedSend.ts` (fixed) | `broadcastState: "REJECTED"` meant "never submitted" and `"UNKNOWN"` covered both a node's rejection and a lost answer. | `submission` / `inclusion` / `execution` fields separate the three questions; an occupied nonce is not reported as a rejection. Legacy fields unchanged. | `tests/guardAndAttribution.test.ts` (submission lifecycle) |
| SEC-17 | Low | `src/guard/preflight.ts`, `src/monitor/poolMonitor.ts` (fixed) | An unreadable payer code, sender balance, sponsor code or vault balance crashed the run or was reported as `0`; a failed `willPay` simulation read like a sponsor decision. | The guard fails closed and reports `unknown`; the monitor flags `lockedBalanceUnknown` / `payerKindUnverified`; the simulation gap is labelled `simulationUnavailable`. | `tests/guardAndAttribution.test.ts` (preflight, pool monitor) |
| SEC-18 | Low | `src/verify/runner.ts` (fixed) | Final account snapshots and registry reads used unpinned `latest`, and the CLI `preflight` defaulted to the `latest` nonce while the SDK used `pending`. | Snapshots are pinned to one block number and hash; the CLI resolves the pending nonce like the SDK and prints its source. | `tests/verification-integrity.test.ts`, `tests/cli.test.ts` |
| SEC-19 | Low | `src/security/secretScan.ts` (fixed) | The key-name rule did not match a quoted JSON key (`{"privateKey": "0x…"}`), so such a file was flagged only by the catch-all rule for unexplained literals. | The rule accepts the closing quote of a JSON key. The catch-all rule is unchanged. | `tests/guardAndAttribution.test.ts` ("a reviewed value assigned to a key-like name is still a finding") |
| SEC-20 | Low | `src/security/secretScan.ts`, `src/verify/evidence.ts` (fixed) | The new evidence fixture failed the secret scan: 22 public values that no key name identifies (signature components, event topics), and block hashes stored under a key called `hash`. | Block references are keyed `blockHash` and a hash named by a `blockHash` field is public anywhere, like a transaction hash. The other 22 values are listed one by one in `evidence/reviewed-hex.txt`, each with a comment; the scan accepts exactly those and no other. No pattern was widened for them. | `tests/guardAndAttribution.test.ts` (public hashes and reviewed values; the repository scans clean) |

## Findings register (v1.1.8 author self-review)

| ID | Severity | Affected | Finding | Fix / mitigation | Regression test |
|----|----------|----------|---------|------------------|-----------------|
| SEC-01 | Medium | `src/guard/preflight.ts` stage 2 (fixed) | Nonce was read from `latest` only: queued mempool txs could make a "matching" nonce collide at inclusion. | `resolvePendingNonce` prefers `pending`, reports `latest` fallback explicitly (`source`, `pendingSupported` in check details); mismatch remains FAIL. `PendingNonceManager` reserves distinct nonces in-process. | `resolvePendingNonce prefers…`, `…falls back…explicitly`, manager sequential tests, preflight pending-ahead BLOCK |
| SEC-02 | Medium | `src/guard/guardedSend.ts` (fixed) | Send-RPC cast had no acceptance state: timeouts after acceptance looked identical to rejections, inviting unsafe rebroadcast with the same nonce. | `broadcastState: ACCEPTED | REJECTED | UNKNOWN`; locally computed hash preserved on send errors; `already known` treated as ACCEPTED and polling continues. | already-known ACCEPTED test; send-error UNKNOWN test; blocked REJECTED test |
| SEC-03 | Medium | `src/guard/guardedSend.ts` (fixed) | Attribution throwing after receipt confirmation downgraded a mined tx to `unconfirmed` and dropped the receipt. | Attribution isolated in its own try/catch; result stays `confirmed` with receipt preserved and `receiptError` set. | attribution-failure-keeps-receipt test |
| SEC-04 | Low | `src/rpc/client.ts` `waitForRawReceipt` (fixed) | First transient RPC error aborted receipt polling. | Poll through errors to the deadline; rethrow only if no poll ever succeeded. | polling-through-errors + timeout-rethrow tests |
| SEC-05 | Low | `src/diagnostics/feeAttribution.ts` (fixed) | Block-level vault/sender deltas are aggregates: unrelated same-block txs can mimic this tx's fee signature. | Transaction-level evidence (trace frame, `QuotaReserved` log) outranks deltas; contradictory deltas → `SPONSORED_UNRESOLVED`; vault inference requires unknown sender delta. Custom adapters (`SponsorAdapter`) can supply payer-specific evidence. | same-block aggregate/mixed tests, contradiction tests |
| SEC-06 | Low | `src/guard/preflight.ts` stages 1/2/5 (fixed) | Missing RPC responses (block, balance, code, nonce, simulation transport) crashed or mislabeled outcomes. | Explicit FAIL checks with default-deny summaries; simulation transport errors reported as “unavailable”, never claimed as reverts. | getBlock/getBalance failure tests, transport-error test |
| SEC-07 | Info | `src/protocol/tx0x53.ts` | Per the Pharos spec test vector implemented in `computePayerDigest` (verified bit-for-bit against the official vector in the unit suite), the payer digest binds `(chainId, sender, nonce, fees, gasLimit)` — not target/calldata. Re-confirm against future spec revisions before relying on this beyond Atlantic v0.19.0. Sender signature binds the full tx. A payer signature is therefore replayable across targets for the same sender+nonce+fees+gas on the same chain, but only within the payer's own policy (`willPay` still gates every call). | Documented protocol property; no code change possible client-side. Relayers should treat payerData as authorization for the *policy*, and rely on `willPay` target checks. | domain-separation round-trip test |
| SEC-08 | Info | `src/protocol/tx0x53.ts` | Integer handling: all fee/quota math uses `bigint`; `value` bounded to uint256 in validation; gas×fee products cannot overflow JS numbers because they never become JS numbers. | No change needed; covered by bounds tests. | uint256-bounds test |
| SEC-09 | Info | all RPC paths | **RPC trust assumption:** preflight and attribution are only as honest as the endpoint. A malicious RPC can lie about nonce, vault state, `willPay` returns, receipts, or traces. | Mitigations available to operators: dedicated/archive endpoints, cross-checking with a second RPC, verifying receipts/logs on an explorer. The library surfaces *which* evidence each decision used (`sponsorDecisionSource`, check details) so trust can be audited. | n/a (operational) |
| SEC-10 | Info | `src/security/secretScan.ts` | Scanner is a heuristic: 64-hex literals in docs are now findings, generic key-name assignments are caught, but a key split/obfuscated across files or encoded would evade it. | `.gitignore` covers `.env*`; `.env.example` ships blank; CI runs the scan. Treat as seatbelt, not proof. | secret-scan unit tests (clean/leaked/docs/generic/dummy) |

## Verified properties (no finding)

- **Low-s enforcement** on sign and recover for both sender and EOA-payer
  signatures; `y_parity ∈ {0,1}`; malformed RLP, wrong field counts,
  non-canonical integers, trailing bytes, bad access lists, wrong address
  lengths all throw at decode (17 malformed-input tests).
- **Canonical `willPay` return:** only the exact 32-byte `…01` is approval;
  dirty upper bits and empty/short returns are declines.
- **Default-deny breadth:** BLOCK verdict, WARN verdict (unless `allowWarn`),
  vault WARN/FAIL, and *unknown* vault eligibility all prevent broadcast.
- **No secret handling defects found:** keys are never logged or persisted by
  the library; reports/proofs contain only public addresses and hashes;
  `npm audit` reported 0 vulnerabilities at v1.1.9 (120 packages, 12 Dec 2026).
  This is the registry's view of the dependency tree on that date, not a
  statement about the code.
- **Nothing here is an independent audit.** The registers above are the
  author's own review. No third party has reviewed this code.

## What the secret scanner does and does not do

`npm run secret-scan` reports a `PASS` when it finds nothing matching its
patterns. It looks for 64-hex-character literals in key-shaped contexts,
private-key prefixes, generic `PRIVATE_KEY = …` assignments and `.env`-style
files. It does **not** detect every encoding, a key split across lines or
files, or secrets inside binary files. A `PASS` means "nothing matching these
patterns was found".

A 32-byte value is public when a `txHash`, `transactionHash` or `blockHash`
field names it anywhere in the workspace, or when it is one of the values in
`evidence/reviewed-hex.txt` — public chain data that no key name identifies,
listed one per line with a comment. That list exempts a standalone literal
only; the private-key assignment rules run regardless of it.

## Residual risks (accepted, documented)

1. **TOCTOU:** state (nonce, quota, vault, target) can change between
   preflight and inclusion. Preflight reduces, never eliminates, this window.
2. **Multi-process nonce races:** `InProcessNonceCoordinator` and
   `PendingNonceManager` coordinate `(sender, nonce)` slots in-process only
   (memory-backed, reset on process restart). Multi-process relayers MUST
   supply a distributed `NonceCoordinator` (e.g. Redis/Postgres lease) or
   serialize per-sender sends externally.
3. **Archive dependence:** standalone attribution without snapshots/logs may
   legitimately end at `SPONSORED_UNRESOLVED` on pruned public RPCs.
4. **Traces unavailable on the public RPC.** `debug_traceTransaction` answers
   HTTP 403 there. Both `sponsorWillPay` and nested `callTracer` parsers in
   `parseSponsorTrace` are validated against synthetic unit-test fixtures,
   not against a live tracing node. A1 and A2 remain `CORROBORATED`, not
   `CONFIRMED`; the confidence field says which.
5. **The sponsor vault is shared.** Its movement over the historical window
   is not fully explained by the six recorded transactions; the residual is
   reported as `UNEXPLAINED`. In multi-transaction blocks, sibling activity
   touching the same sender, same payer, or `SponsorRegistry` causes
   attribution without transaction-specific evidence to return
   `SPONSORED_UNRESOLVED` (`SAME_BLOCK_ACTIVITY_AMBIGUOUS`).
6. **Live-send paths were not executed for v1.1.9–v1.1.12.** They spend quota.
   They are covered by deterministic tests against mocked / in-process RPCs only.

## v1.1.11 Self-Review Hardening Items & Regression Coverage

| # | Hardening Item | Fix Summary | Regression Tests |
|---|---|---|---|
| 1 | Nonce coordination in `guardedSend` | Wired `NonceCoordinator` (`InProcessNonceCoordinator`, `PendingNonceManager`, `NonceReservationError`, `getDefaultNonceCoordinator`, `releaseDefaultNonceReservation`) + process-wide in-flight lock without mutating `tx.nonce`; `next()` skips reserved slots; `pruneCommittedBelow()` prunes only old `COMMITTED` slots (never `IN_FLIGHT`/`UNKNOWN`). | `tests/v1111-hardening.test.ts` (10 tests) |
| 2 | Conservative same-block attribution | Inspects containing block sibling txs (`sameSender`, `samePayer`, `SponsorRegistry`); fails closed (`SPONSORED_UNRESOLVED`) without tx-specific evidence both on conflict (`SAME_BLOCK_ACTIVITY_AMBIGUOUS`) and when block inspection is unavailable (`BLOCK_ACTIVITY_UNAVAILABLE`); separate `evidence/block-activity.json` fixture; tightened null/non-negative vault check. | `tests/v1111-hardening.test.ts` (9 tests) |
| 3 | Hardened trace parsing | `parseSponsorTrace` supports both top-level `sponsorWillPay` and nested `callTracer` trees; canonical 32-byte bool only; ambiguous multi-frame -> `INCOMPLETE`; reverts -> declined with reason. | `tests/v1111-hardening.test.ts` (4 tests) |
| 4 | Sender decline-gas reserve warning | Added advisory `sender_decline_gas` `WARN` check (`value + gasLimit × maxFeePerGas`); does not block otherwise valid sponsor-approved sends in `guardedSend`. | `tests/v1111-hardening.test.ts` (4 tests) |
| 5 | `decodeSponsoredTx` signature bounds | Enforces secp256k1 bounds & EIP-2 low-s by default (`validateSignature: true`); explicit `{ validateSignature: false }` structural opt-out + `validateSponsoredTxSignature` helper. | `tests/tx0x53.test.ts` (24 tests) |
| 6 | Docs & metadata alignment | Updated version to `1.1.11`, test count to `179`, and synchronized release docs (temporary submission-field drafts were removed in `v1.1.12`). | `tests/cli.test.ts`, `tests/historical-replay.test.ts` |
| 7 | Legacy `broadcastState` clarity | Marked `broadcastState` `@deprecated`; documented `submission`/`inclusion`/`execution` as authoritative and pinned exact state mappings. | `tests/v1111-hardening.test.ts` (1 comprehensive matrix test) |

### Recovering an `UNKNOWN` `guardedSend` outcome

When `guardedSend` returns `submission === "UNKNOWN"`, the `(sender, tx.nonce)` slot remains locked to prevent accidental rebroadcast. Check `res.txHash` on-chain first, and release the slot only after confirming non-inclusion:

```ts
import {
  getRawTransactionByHash,
  guardedSend,
  releaseDefaultNonceReservation,
} from "pharos-sponsor-guard";

const res = await guardedSend({ client, tx, senderPrivateKey });
if (res.submission === "UNKNOWN" && res.txHash) {
  const onChain = await getRawTransactionByHash(client, res.txHash);
  if (onChain === null) {
    // Only after confirming the node/network does not hold res.txHash:
    releaseDefaultNonceReservation(client, res.preflight.sender, tx.nonce);
  }
}
```
