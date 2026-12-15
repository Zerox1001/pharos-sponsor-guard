# Protocol

Supported target: **Pharos Atlantic Testnet v0.19.0**, chain ID **688689**,
native token **PROS**, native sponsored transaction type **`0x53`**
(EIP-2718 envelope `0x53 ‖ rlp([14 fields])`). This library implements the
client side of that format; it does not implement node consensus.

## 0x53 transaction layout (14 fields)

| # | Field | Encoding |
|---|-------|----------|
| 1 | `chainId` | canonical RLP integer |
| 2 | `nonce` | canonical RLP integer (uint64-bounded in validation) |
| 3 | `maxPriorityFeePerGas` | canonical RLP integer |
| 4 | `maxFeePerGas` | canonical RLP integer |
| 5 | `gasLimit` | canonical RLP integer (uint64-bounded) |
| 6 | `to` | empty (creation) or 20-byte address |
| 7 | `value` | canonical RLP integer (uint256-bounded) |
| 8 | `data` | byte string |
| 9 | `accessList` | list of `[address, storageKeys[]]` (EIP-2930) |
| 10 | `payer` | 20-byte address (sponsor EOA or contract) |
| 11 | `payerData` | byte string (contract: arbitrary; EOA: 65-byte `r‖s‖yParity` sig) |
| 12 | `yParity` | `0x00`/`0x01` logical (encoded `0x`/`0x01`) |
| 13 | `r` | sender signature scalar |
| 14 | `s` | sender signature scalar (low-s enforced) |

Digests (per the Pharos sponsored-transaction specification):

- Sender digest: `keccak256(0x53 ‖ rlp(first 11 fields))`
- Payer digest: `keccak256(0x53 ‖ 0x00 ‖ rlp([chainId, sender, nonce, maxFeePerGas, maxPriorityFeePerGas, gasLimit]))`
- Tx hash: `keccak256(0x53 ‖ rlp(all 14 fields))` — computed locally at sign
  time, which is why `guardedSend` can preserve the hash even if the send
  RPC response is lost.

Canonicality rules enforced at decode: exact field count, scalar types,
minimal-length integers (leading-zero rejection incl. single `0x00`),
20-byte `payer`/`to`, access-list tuple shape and 32-byte storage keys,
`y_parity ∈ {0,1}`, trailing-byte rejection (via strict RLP decode), and full
field validation. Structurally-decoded but cryptographically invalid
signatures (`r=0`, high-`s`) are rejected at recovery.

Intrinsic gas: 21,000 base + 32,000 creation + EIP-3860 initcode words
(2/32-byte word) + calldata (4 zero / 16 non-zero, including `payerData`
bytes) + access list (2,400/address + 1,900/key). `willPay` authorization gas
is capped at `min(remaining gas after intrinsic, 20,000,000)`.

## PaymentContext & willPay

Contract payers are authorized by `willPay(PaymentContext)` (selector
`0x1e0cf379`, `ISponsor` interface ID). The context is exactly 8 fields:
`(chainId, sender, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas,
calls[1], payerData)`, where the single call is `(to, value, data)`.
Only the canonical 32-byte ABI boolean `…01` counts as approval; dirty upper
bits, short/empty returns, reverts, and out-of-gas all mean decline.

On Atlantic the node calls `willPay` with `msg.sender` = recovered sender,
so the preflight simulation uses `eth_call` *from* the sender account to
preview the same identity semantics.

## Fees, quota, and the water level (Atlantic v0.19.0 rules)

- **Reservation:** at execution the payer's policy budget is charged
  `gasLimit × maxFeePerGas` upfront (`QuotaReserved` for ChallengeSponsor).
- **Settlement:** SponsorRegistry settles `gasUsed × effectiveGasPrice` at
  block end; unused-gas refunds do not offset the upfront check.
- **Decline:** if `willPay` is false/reverts/OOG at execution, the tx is
  still *included* with `status=0x0`, the sender pays gas, and no quota
  write persists.
- **Approved revert:** if `willPay` approves and the target then reverts,
  the tx is included with `status=0x0`, the sponsor pays gas, and quota
  remains deducted. This asymmetry is the core boundary this library exists
  to detect (see [FEE-ATTRIBUTION.md](./FEE-ATTRIBUTION.md)).
- **Water level:** a payer vault below `20B × maxGasPriceOf` (≈400 PROS at a
  20 gwei cap) can be rejected *before inclusion* at the vault/admission
  layer — a different failure class from execution-time decline, surfaced by
  preflight stage 3 and the pool monitor.

## Compatibility evidence

- The official Pharos `sponsored_transaction.md` test vector (chain 1337)
  decodes, re-encodes, and hashes **bit-for-bit** in the unit suite,
  including both digests and sender/payer recovery.
- `ChallengeSponsor` ABI surface (decision enum order, `QuotaReserved`,
  `remainingBudgetWei`, `checkPayment`) matches the starter-kit contract
  source; selector `0x1e0cf379` is asserted at encode time, and earlier
  releases checked it against the on-chain contract.
- Six Atlantic transactions produced by v1.1.0 (see
  [VERIFICATION.md](./VERIFICATION.md)) are re-verified by v1.1.12 with
  `npm run verify-historical`, online and offline.

## Version lineage (evidence-relevant changes only)

| Release | Change class | Live-proof impact |
|---------|--------------|-------------------|
| v1.1.0 (`8335bf3f…`) | Boundary suite executed; proof generated | **Generating commit for all submitted hashes** |
| v1.1.1 | `guardedSend` preserves txHash after broadcast | No proof-path behavior change |
| v1.1.2 | Audit hardening (dry-run seeding, attribution contradictions, secret-scan, payer-aware gas) | Classifications re-verified unchanged live |
| v1.1.3 | Docs/screenshots | None |
| v1.1.4 | Dry-run separate paths, AUDIT.md removed, nonce example, send-hash preservation, Vitest 5 | None on proof cases |
| v1.1.5 | `engines.node` for Vitest 5 | None |
| v1.1.6 | Receipt polling through errors, attribution isolation, identity-spoof example script | None on proof cases |
| v1.1.7 | README/proof docs, composition example | None |
| v1.1.8 | Nonce manager, SponsorAdapter refactor (backward compatible), broadcast acceptance states, RPC-failure hardening, judge-demo, `--confirm-live` gate, 74 tests | None on proof cases (re-verified) |
| v1.1.9 | `verify-historical` (online and `--offline`), evidence confidence, assertion-driven statuses, submission/inclusion/execution fields, protected-output guard, missing-is-not-zero fixes, 148 tests | None on proof cases: all six re-verified PASS, online and offline. v1.1.0 files unchanged (checksummed) |
| v1.1.10 (`6f01aa29…`) | `unresolvedFeeWei` & `attributionComplete`, observed vs expected reservation ratio, historical calldata & A1 `payerData` verification, 151 tests | None on proof cases: all six re-verified PASS, online and offline. v1.1.0 files unchanged (checksummed) |
| v1.1.11 (`bd6d26bd…`) | Nonce coordination in `guardedSend`, conservative same-block attribution, nested `callTracer` trace parsing, `sender_decline_gas` WARN check, strict `decodeSponsoredTx` signature bounds, legacy `broadcastState` clarification, 179 tests | None on proof cases: all six re-verified PASS, online and offline. v1.1.0 files unchanged (checksummed) |
| v1.1.12 | LF line-ending fix for `SUBMISSION_PROOF.md` + `.gitattributes`, `final-audit/` → `final-checks/`, untracked generated reports, `replay-proof` `confidence`/`evidenceState` label consistency, removed `SUBMISSION_FIELDS` drafts, offline vs read-only wording, `.gitignore` hygiene, 180 tests | None on proof cases: `sha256sum -c` passes 5/5 raw and all six cases PASS online and offline |
