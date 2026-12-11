# Security

Author self-review scope at v1.1.8 (written by the project author with AI assistance in-session; **not** an independent external audit): signature validation, replay protection, sender
recovery, payer authorization, nonce management, transaction encoding,
integer handling, RPC trust assumptions, quota accounting, concurrency,
error handling, and secret exposure. Severity guide: Critical = fund/quota
loss or key compromise in normal use; High = incorrect broadcast/attribution
reachable by an RPC peer or race; Medium = degraded safety margin; Low =
robustness/cosmetic.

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
  `npm audit` = 0 vulnerabilities at v1.1.8.

## Residual risks (accepted, documented)

1. **TOCTOU:** state (nonce, quota, vault, target) can change between
   preflight and inclusion. Preflight reduces, never eliminates, this window.
2. **Multi-process nonce races** are out of scope for the in-process manager;
   serialize senders per account across processes.
3. **Archive dependence:** standalone attribution without snapshots/logs may
   legitimately end at `SPONSORED_UNRESOLVED` on pruned public RPCs.
