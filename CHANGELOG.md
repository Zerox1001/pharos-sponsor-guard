# Changelog — pharos-sponsor-guard

All notable changes are documented here. This project follows the Atlantic
testnet v0.19.0 sponsored-transaction (type 0x53) specification conventions.

## [1.1.7] — 11 Dec 2026

Documentation/example polish only (no core logic, protocol, or test changes):

- README gains "The Hard Problem We Solve" (identical `status=0x0` receipts,
  opposite fee bearers) before the judge-verification block, and a
  "Composition Example" section pointing at the new minimal relayer flow.
- `examples/composition-relayer.ts` added: build unsigned `0x53` tx →
  `runPreflightGuard` → `guardedSend` (default-deny) →
  `attributeTransactionFee`. Illustrative placeholders only; no keys.
- `SUBMISSION_PROOF.md` gains a top note explaining B2 was deliberately
  broadcast (despite preflight correctly flagging it) solely to prove the
  approved+reverted quota-burn attribution claim on-chain.

## [1.1.6] — 11 Dec 2026

Reviewer-list close-out (items 2–4 implemented with tests; item 1 prepared):

- **`waitForRawReceipt` no longer ends the wait on the first RPC error:** it
  keeps polling through transient failures until the timeout, returning a
  mined receipt when one appears; only a wait with zero successful responses
  rethrows the transport error.
- **`guardedSend` attribution is isolated:** if fee attribution fails after
  the receipt is confirmed, the result stays `confirmed` with the receipt
  preserved and the attribution error reported separately, instead of
  downgrading a mined tx to unconfirmed.
- `.gitignore` now covers `reports/dry-run-*`.
- `examples/identity-spoof-b.ts` (new, opt-in): strengthens the identity
  boundary — Account B (which has quota) sends with Account A's address in
  `payerData`; quota keys to the recovered sender (B), not the claim. Gated
  behind `CONFIRM_SPEND_B_QUOTA=1` + the known B address check because it
  spends B quota; key-less preflight prediction verified ALLOW live.
  Not part of the submitted proof unless run and attached separately.
- Tests: +3 (receipt polling through errors, timeout rethrow, attribution
  failure keeps confirmed receipt). 36/36 pass.

## [1.1.5] — 11 Dec 2026

- `engines.node` corrected to `^22.12.0 || ^24.0.0 || >=26.0.0` to match the
  Vitest 5.1.2 requirement introduced in 1.1.4 (was `>=20.0.0`, which could
  fail `npm test` on Node 20). README states the requirement above the judge
  commands. No other change; v1.1.0 live proof unchanged.

## [1.1.4] — 11 Dec 2026

Reviewer-feedback fixes:

- **Dry-run can no longer overwrite the live proof:** `verify --dry-run` now
  defaults to separate `reports/dry-run-{report.md,report.json,proof.md}`
  paths (live defaults unchanged); README judge commands pass the separate
  paths explicitly. Explicit `--out-*` flags always win.
- **`AUDIT.md` removed:** it described AI-assisted verification in terms that
  could be read as a named external reviewer. The file and its README links
  are deleted; the factual verification results remain in
  `SUBMISSION_PROOF.md` and the live reports.
- **README example:** nonce is fetched from chain (`pending` block tag)
  instead of hardcoded `0n`, which the nonce-mismatch FAIL would block for
  any used wallet.
- **`guardedSend`:** a failure of the send RPC itself now returns
  `status: "unconfirmed"` with the locally computed `txHash` preserved (the
  node may have accepted the tx before the connection failed) instead of
  throwing with the hash lost.
- **Dependencies:** `vitest` upgraded to `^5.1.2`; `npm audit` reports
  0 vulnerabilities (was 3 in dev tooling). 33/33 tests pass.

## [1.1.3] — 10 Dec 2026

Documentation-only release (no code behavior change):

- README gains a top "Judge Verification in 60 Seconds" block (key-less
  commands, live-proof pointer) and real terminal screenshots captured from
  live Atlantic RPC output (`docs/demo-preflight-block.png`,
  `docs/demo-preflight-allow.png`, `docs/demo-attribution.png`,
  `docs/demo-monitor.png`).
- `AUDIT.md` added: independent audit summary (compliance PASS, protocol/code
  PASS 8.8/10, Critical 0 · High 0) with auditor live-execution results and the
  v1.1.2 remediation record.

## [1.1.2] — 10 Dec 2026

Post-audit hardening release (full findings M1–M4 / L1–L14 against v1.1.1).
The v1.1.0 live on-chain proof in `SUBMISSION_PROOF.md` is unchanged and remains
valid: no change below alters live-case outcomes for the submitted evidence set.
`runBoundaryVerification` is no longer re-exported from the package barrel
(L10) — import it from `dist/verify/runner.js`.

### Fixed — Medium

- **M1 Key-less dry-run:** `verify --dry-run` without keys now seeds the public
  A/B/C proof addresses (`CHALLENGE_PUBLIC_ACCOUNTS`) for read-only preflight
  predictions against real budgets instead of zero-budget dummies (previously
  3/5, exit 1). B2 dry-run pass now also requires `willPay` approval. Proof
  template §4 signposts the key-less reproduction path.
- **M2 Attribution contradictions:** fallback heuristics now degrade to
  `SPONSORED_UNRESOLVED` when snapshot/block deltas contradict each other
  (quota decreased but sender paid full fee; sender paid zero but vault
  unchanged) instead of guessing. Vault-unchanged inference requires the
  sender delta to be unavailable.
- **M3 Secret scan:** unexplained 32-byte hex literals are blocking findings
  in docs/JSON too (previously warning-only outside code); two-pass scan
  exempts known transaction hashes (JSON `txHash` fields + `/tx/` URLs)
  anywhere; generic `privateKey`/`secretKey` assignment detection with
  dummy-fixture exemption; result now reports `configuredSecretsLoaded`.
- **M4 Gas sizing:** preflight also tries payer-aware `eth_estimateGas`
  (`payer`/`payerData` fields, spec-recommended) and keeps the
  estimate + 65k willPay heuristic as a floor (max of both, sanity-bounded).

### Fixed — Low

- **L1** README no longer states a stale unit-test count.
- **L2** `validateSponsoredTxFields` bounds `value` to uint256, validates
  `data`/`payerData` hex, and checks access-list address/key sizes.
- **L3** `computeIntrinsicGas` includes EIP-3860 initcode word cost on creation.
- **L4** `selectFeeParams`: vault gas-price cap now wins over the baseFee floor.
- **L5** Known-but-unmined transactions classify as `PENDING_NOT_INCLUDED`
  (`status: "pending"`, `sponsorApproved: null`) instead of rejected.
- **L6** Pool monitor: `lockedBalanceOf`/`withdrawalOf` read failures degrade
  to a CRITICAL snapshot for that sponsor instead of aborting the run;
  runway text no longer hardcodes a gas assumption.
- **L7** Runner A1/A2: pre-broadcast captures and signing moved inside the
  try/catch, so failures still produce complete reports.
- **L8** Relayer example blocks WARN verdicts by default (matching
  `guardedSend`); `allowWarn` opt-in added.
- **L9** CLI `attribute` continues past a failing hash (exit 1 at end);
  CLI `budget` tolerates sponsors without `remainingBudgetWei`.
- **L10** Barrel no longer re-exports `./verify/runner.js` (node:fs) into SDK bundles.
- **L11** Preflight fails when `maxGasPriceOf(payer)` is 0 (no cap configured).
- **L12** Preflight nonce mismatch is FAIL (was WARN); `guardedSend` already
  blocked WARNs by default, so broadcast behavior is unchanged.
- **L13** RLP scalar decode rejects single-zero `0x00` as non-canonical.
- **L14** Test mocks documented as shape stubs; live paths covered by the
  on-chain proof and CLI live checks.

### Changed

- **I4** Proof `producedByCommit` auto-detects `v<package.json version>` when
  `PROOF_COMMIT` is unset.

## [1.1.1] — 10 Dec 2026

Frozen Build Gasless on Pharos submission (live proof produced with v1.1.0).
`guardedSend` preserves `txHash` with `status: "unconfirmed"` when receipt
lookup fails after broadcast.
