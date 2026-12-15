# Changelog — pharos-sponsor-guard

All notable changes are documented here. This project follows the Atlantic
testnet v0.19.0 sponsored-transaction (type 0x53) specification conventions.

## [1.1.12] — 15 Dec 2026

**Release title: Release Hygiene, Checksum Line-Ending Alignment & Wording Precision.**

Hygiene and documentation patch on top of `v1.1.11` (`bd6d26bd6776295f164551037c88d350fdf3a610`). Broadcasts no transactions, consumes zero quota, adds no features, and leaves all protected `v1.1.0` historical evidence values untouched.

### Fixed

- **Checksum line endings:** Converted `SUBMISSION_PROOF.md` from CRLF to LF (content unchanged) and added a minimal `.gitattributes` enforcing `eol=lf` for `SUBMISSION_PROOF.md`, `evidence/**`, and `reports/**` so `sha256sum -c evidence/checksums.sha256` passes on Linux and Windows without normalization workarounds.
- **README wording precision:** Clarified that `npm run verify-historical -- --offline` replays a recorded fixture without querying the chain (pointing to online `npm run verify-historical` or the explorer for chain confirmation), and updated the `SUBMISSION_PROOF.md` note to reflect the added B2/historical-evidence notes and corrected `--confirm-live` command.
- **Naming & author-validation labeling:** Renamed `final-audit/` to `final-checks/` with an explicit `"Author's own validation, not an independent audit."` header in each file; replaced `"independently reproduces"` with `"replays"` and `"independent control"` with `"separate control"` in `docs/demo/CAPTIONS.srt` and `docs/demo/DEMO-SCRIPT.md`.
- **Untracked generated reports:** Removed the six gitignored generated outputs (`reports/dry-run-*`, `reports/replay-proof.json`, `reports/historical-verification.*`) from Git tracking (`git rm --cached`) while preserving the two immutable `v1.1.0` proof reports (`reports/verification-report.{json,md}`), so running documented read-only commands no longer dirties the working tree.
- **Evidence-label consistency (`replay-proof`):** Updated `examples/replay-proof.ts` to include `evidenceConfidence` in `ReplayRow` and print `confidence=<CONFIRMED|CORROBORATED|...> evidenceState=<state>` (matching `verify-historical` and `judge-demo` where A1/A2 are `CORROBORATED` and B1–B4 are `CONFIRMED`), with a regression test covering all six historical cases (`180` tests total across 7 files).
- **Removed submission-field drafts:** Deleted `SUBMISSION_FIELDS_v1.1.10.md`, `SUBMISSION_FIELDS_v1.1.11.md`, and `SUBMISSION_FIELDS_v1.1.12.md` from the repository and updated references so no `<to-be-filled...>` placeholders remain tracked.
- **Offline vs. read-only RPC wording:** Clarified across README, docs, CLI help, `final-checks/*`, and example headers that `npm run replay-proof` queries the RPC read-only (not offline), reserving `"offline"` for `verify-historical --offline`, `npm run demo`, and `npm run judge-demo`.
- **Workspace hygiene:** Added `*.zip`, `*.tgz`, and `docs/demo/demo-player.html` to `.gitignore` so local archives and presentation drafts are not staged or packed.
- **Fresh-eyes wording & version consistency:** Updated version metadata (`1.1.12`), test counts (`180`), coverage percentages, tarball file count (`66`), and `"audit"` / `"independent"` wording across README, docs, manifests, and demo scripts.

## [1.1.11] — 14 Dec 2026

**Release title: Security & Attribution Hardening — Nonce Coordination, Same-Block Conservatism, Trace Parsing & Codec Strictness.**

Focused hardening release on top of `v1.1.10` (`6f01aa295f668220b0cf878830c3ea7dbe025c3a`). Broadcasts no transactions, consumes zero quota, and leaves all protected `v1.1.0` historical evidence files byte-for-byte identical.

### Fixed

- **Nonce coordination in `guardedSend`:** Added `NonceCoordinator`, `InProcessNonceCoordinator`, `NonceReservationError`, `getDefaultNonceCoordinator`, and `releaseDefaultNonceReservation`, and implemented `NonceCoordinator` on `PendingNonceManager` (with `next()` skipping reserved/committed/unknown slots and `pruneCommittedBelow()` safely pruning only old `COMMITTED` entries while never pruning `IN_FLIGHT` or `UNKNOWN` slots). `guardedSend` reserves `(sender, tx.nonce)` before preflight/broadcast without mutating `tx.nonce`, blocks same-process concurrent sends on the same nonce, releases on preflight block or explicit node rejection (`submission === "REJECTED"`), and keeps reservations sticky on `ACCEPTED` and `UNKNOWN` outcomes until verified.
- **Conservative same-block fee attribution:** `collectAttributionEvidence` inspects sibling transactions in the containing block for same-sender, same-payer, and `SponsorRegistry` activity (`sameBlockActivity`). When transaction-specific evidence (`QuotaReserved` log or valid trace) is absent, `interpretAttributionEvidence` fails closed to `SPONSORED_UNRESOLVED` (`feeBearer: "UNRESOLVED"`) both when conflicting sibling activity is present (`SAME_BLOCK_ACTIVITY_AMBIGUOUS`) AND when full block transaction inspection is unavailable (`BLOCK_ACTIVITY_UNAVAILABLE`). Added companion `evidence/block-activity.json` for offline historical replay while keeping all five protected `v1.1.0` evidence files byte-for-byte identical. Also tightened `ChallengeSponsorAdapter` so unavailable (`null`) or non-negative vault deltas never infer sponsor payment.
- **Hardened trace parsing (`parseSponsorTrace`):** Supports both custom top-level `sponsorWillPay` frames and standard nested Geth `callTracer` trees matching `(payer, willPay selector)`. Enforces canonical 32-byte boolean outputs, maps frame errors/reverts to declined with preserved reasons, and conservatively treats multiple matching frames as `INCOMPLETE` (ambiguous).
- **Sender decline-gas reserve warning:** Added advisory `sender_decline_gas` preflight check (`WARN` when ordinary balance covers `tx.value` but not `tx.value + gasLimit × maxFeePerGas`; `PASS` when covered). Does not block otherwise valid sponsor-approved transactions in `guardedSend`.
- **Strict `decodeSponsoredTx` signature validation:** `decodeSponsoredTx` now enforces secp256k1 bounds and EIP-2 low-s by default (matching `encodeSponsoredTx`), with an explicit `{ validateSignature: false }` opt-out for raw structural inspection and a standalone `validateSponsoredTxSignature` helper.
- **Legacy `broadcastState` clarity:** Explicitly deprecated legacy `broadcastState` in favor of the authoritative `submission`, `inclusion`, and `execution` lifecycle fields, documenting why `broadcastState: "UNKNOWN"` coexists with `submission: "REJECTED"` on post-sign node rejections for pre-v1.1.9 compatibility.
- **Documentation & metadata alignment:** Synchronized version metadata across `package.json`, `package-lock.json`, `src/cli.ts`, and docs, and updated test counts (`179` across 7 files; submission-field draft files added here were removed from the repo in `v1.1.12`).

## [1.1.10] — 13 Dec 2026

**Release title: Financial Reconciliation & Evidence Precision.**

Narrow correctness patch on top of `v1.1.9` (`f1143b850a90e7d1ead75d97a4d3059250c7f836`). Broadcasts no transactions, consumes zero quota, and leaves all protected `v1.1.0` historical evidence files (`SUBMISSION_PROOF.md`, `reports/verification-report.*`, `evidence/historical-manifest.json`, `evidence/chain-evidence.json`) byte-for-byte identical.

### Fixed

- **V119-01 — Financial reconciliation:** Added `unresolvedFeeWei` and `attributionComplete` to `FinancialReconciliation.totals` with mandatory `financial_totals_balance` (`sponsorPaid + senderPaid + unresolved === gasExpenditure`) and `unresolved_fee_wei` assertions; propagated unresolved liability into `sponsorVaultWindow` (suppressing residual when attribution is incomplete) and account-level reconciliation (never representing uncertain liability as zero).
- **V119-05 — Observed reservation precision:** Separated `expectedReservationWei` from `observedReservationWei` and `observedQuotaConsumptionWei` in `FinancialReconciliation.reservations`, computing `reservedPerFee` strictly from observed reservation evidence (returning `null` when missing or fee is zero) across JSON, Markdown, and CLI outputs.
- **V119-03 — Historical transaction semantics:** Decoded and verified `ReferenceApp.run(uint256)` and `ChallengeSponsor.willPay(PaymentContext)` calldata (`call_operation`) plus A1's spoofed `payerData` (`spoofed_payer_data`) in `verifyCase`, distinguishing unavailable (`INCONCLUSIVE`) from contradictory (`FAIL`) evidence.
- **Targeted regression tests:** Added regression tests in `tests/historical-replay.test.ts` covering V119-01, V119-05, and V119-03.

## [1.1.9] — 12 Dec 2026

**Release title: Attribution Integrity & Reproducible Historical Verification.**

An evidence-quality release. Producing it broadcast no transactions, spent
no quota and handled no private key. The six submitted transactions were
generated by v1.1.0 (`8335bf3fcc800bee802396c7a9c4c5b7b8acef6f`) and were
**not** regenerated; `SUBMISSION_PROOF.md` and
`reports/verification-report.*` are unchanged (SHA-256 in
`evidence/checksums.sha256`).

### Added

- **`npm run verify-historical`** — keyless re-verification of the six
  historical transactions, assertion by assertion, with exact-integer
  financial reconciliation. Default mode is read-only against an RPC;
  `-- --offline` replays the version-controlled fixture
  `evidence/chain-evidence.json` through the same code. Exit codes:
  `0` PASS · `1` FAIL · `2` INCONCLUSIVE · `3` ERROR. Reports go to
  `reports/historical-verification.*` (online) or
  `reports/historical-replay.*` (offline), never to the v1.1.0 files.
- **`evidence/`** — `historical-manifest.json` (the v1.1.0 record,
  transcribed and compared against the protected report by a test),
  `chain-evidence.json` (90 recorded read-only RPC answers),
  `checksums.sha256`, `reviewed-hex.txt`, `README.md`.
- **`evidence/reviewed-hex.txt`** — the 22 public 32-byte values in the
  evidence that no key name identifies (signature components of the sent
  transactions, event topics, one `payerData` word), each with a comment.
  `npm run secret-scan` accepts exactly these values and none other.
- **Evidence confidence on `FeeAttributionResult`** (additive):
  `evidenceConfidence` (`CONFIRMED | CORROBORATED | INFERRED | UNRESOLVED`),
  `traceAvailability`, `evidence[]` (source, scope, availability, block
  hash), `conflicts[]`, `reasons[]`.
- **`collectAttributionEvidence` / `interpretAttributionEvidence`** —
  collection (RPC) and interpretation (pure) as separate functions.
  `attributeTransactionFee` keeps its signature and equals the two in
  sequence.
- **Submission lifecycle on `GuardedSendResult`** (additive): `submission`
  (`NOT_SUBMITTED | ACCEPTED | REJECTED | UNKNOWN`), `inclusion`
  (`PENDING | INCLUDED | NOT_FOUND | UNKNOWN | NOT_APPLICABLE`),
  `execution` (`SUCCESS | REVERTED | UNKNOWN | NOT_APPLICABLE`).
- **Assertion-driven statuses** — every case of `npm run verify` ends in
  `PASS | FAIL | INCONCLUSIVE | NOT_EXECUTED`, derived from its own
  mandatory and optional assertions; the summary prints all four counts.
- **Output guard** — `SUBMISSION_PROOF.md`,
  `reports/verification-report.json` and `reports/verification-report.md`
  are refused as output paths in every mode, before any RPC call. Live
  defaults move to `reports/live-report.*` and `reports/live-proof.md`.
- **`examples/custom-adapter.ts`** — a minimal offline adapter for a payer
  with another event scheme. `npm run judge-demo` is a nine-step flow whose
  lines are labelled `[SIMULATED]`, `[HISTORICAL]` or `[READ-ONLY]`.
- **Docs** — `docs/HISTORICAL-VERIFICATION.md`, `docs/EVIDENCE-MODEL.md`,
  `docs/JUDGE-QUICKSTART.md`, `evidence/README.md`. README rewritten
  judge-first, with reproduction levels 1–4.
- **Coverage floor** (`vitest.config.ts`, for `src/**`): statements 91,
  branches 80, functions 92, lines 92. The CLI entry is excluded from the
  measurement because its tests run it as a child process.
- **CI** (`.github/workflows/ci.yml`) — Node 22/24/26 matrix: typecheck,
  coverage, build, both demos, `verify-historical -- --offline`, a diff
  check over the protected files, secret scan, a check of the tarball's
  contents, and a consumer install of the tarball. Not yet observed running.

### Fixed

- **Missing data acted like zero in finance totals.** A missing fee shrank a
  total, which then compared as `FAIL`. Totals are now unknown
  (`INCONCLUSIVE`) unless every transaction contributed.
- **A sender observed to have paid nothing could be classified as having
  paid.** The "quota unchanged ⇒ declined" rule ignored a zero sender delta.
- **Fixture replay was case-sensitive on addresses.** A checksum-cased
  recording was not found for a lower-case caller and the observation was
  silently reported unavailable.
- **A transport failure after a broadcast was reported as `FAIL`.** It is
  `INCONCLUSIVE`: the transaction may have been accepted.
- **An unreachable RPC produced `FAIL`.** It is now `ERROR` (exit `3`). An
  RPC on another chain id is refused. Only the scheme and host of an RPC URL
  are printed, because a path may carry an API key.
- **Proof narratives were hard-coded.** Every sentence is now generated from
  the cases' structured results, and a failed or inconclusive case is
  reported as such with its reason.
- **Not-run values were printed as `0`, `NONE`, `BLOCKED` or `-`.** They are
  now `UNKNOWN`, `NOT_APPLICABLE`, `NOT_EXECUTED`, `NOT_OBSERVED`.
- **Unpinned `latest` reads.** Account snapshots and registry reads in the
  runner, the pool monitor and `budget` are pinned to one block number and
  hash.
- **`npm run preflight` defaulted to the `latest` nonce.** It now resolves
  the pending nonce like the SDK and prints the source.
- **Unreadable values crashed the run or read as zero**: payer code and
  sender balance in the preflight, sponsor code and vault balance in the
  pool monitor. The guard fails closed and reports `unknown`.
- **A failed sponsor simulation read like a sponsor decision.** It is now
  "simulation unavailable"; the verdict is still `BLOCK`.
- **`npm run secret-scan` failed on the new evidence.** Block hashes were
  stored under a key called `hash`; they are now `blockHash`, and a hash
  named by a `blockHash` field is public wherever it appears, like a
  transaction hash.
- **The secret scanner's key-name rule did not match quoted JSON keys**
  (`{"privateKey": "0x…"}`). Such files were still flagged by the
  catch-all rule; the specific finding now fires too.

### Changed

- README corrected two factual errors: the control case B4 does charge
  Account B's own budget (`0.00033 PROS` reserved, `0.000034266 PROS`
  settled), and `npm run verify` no longer writes the historical proof
  files.
- `reports/historical-*` and `reports/live-*` are git-ignored.
- `npm run replay-proof` is kept for compatibility and superseded by
  `verify-historical`.
- The SDK export surface is unchanged from v1.1.8.

### Tests and measurements

- Tests 74 → **148** in 6 files; no test uses a network or a key. Twelve run
  the CLI and the example scripts end to end against an in-process RPC that
  never accepts a transaction.
- Coverage over all files including the CLI entry (the v1.1.8 measurement
  universe): statements 79.15 → **82.27**, branches 67.11 → **74.98**,
  functions 74.54 → **84.23**, lines 80.29 → **82.50**.
- Library only (`src/**` without the CLI entry), both releases measured the
  same way: statements 86.98 → **92.06%**, branches 71.44 → **80.45%**,
  functions 81.15 → **92.70%**, lines 88.27 → **92.54%**.
- Executed on Node `v22.24.0`, `v24.24.0` and `v26.14.0` (Windows): 148
  tests, `verify-historical --offline` and `judge-demo` pass on each.
- `npm audit`: 0 vulnerabilities (120 packages). `npm pack --dry-run`: 58
  files. The tarball installs into a fresh project; its CLI and SDK work.
- `npm run verify-historical`: `PASS`, exit `0`, online and offline; all six
  cases `PASS`.

## [1.1.8] — 11 Dec 2026

Competition-readiness upgrade. No live transactions broadcast, no quota spent,
no private keys handled; v1.1.7 remains the immutable reference.

- **Nonce management:** `resolvePendingNonce` (pending-first, explicit
  `latest` fallback with diagnostics) + in-process `PendingNonceManager`
  reservations; preflight stage 2 uses both, reporting
  `nonceSource`/`pendingSupported` in check details. Mismatch stays FAIL.
- **SponsorAdapter architecture:** `SponsorAdapter` interface
  (`identifyApproval`, `getQuotaSnapshot`, `decodeSponsorEvents`,
  `identifyFeePayer`) with shipped `ChallengeSponsorAdapter` and
  `challengeSponsorAdapter` export; `attributeTransactionFee` accepts an
  optional trailing `{ adapter }` — existing call sites unchanged.
  Contradictory evidence still degrades to `SPONSORED_UNRESOLVED`.
- **GuardedSend acceptance states:** additive `broadcastState`
  (`ACCEPTED`/`REJECTED`/`UNKNOWN`); `already known` responses proceed to
  receipt polling with the locally computed hash; vault-unknown is an
  explicit default-deny. Default-deny behavior otherwise preserved.
- **Preflight hardening:** latest-block and sender-state RPC failures become
  explicit FAIL checks (no crashes); target-simulation transport errors are
  reported as “simulation unavailable”, distinct from confirmed reverts;
  stage-5 summaries state simulation is not a guarantee of inclusion.
- **Verification safety:** live `verify` now requires `--confirm-live`
  (CLI gate, unit-tested); modes documented as offline / historical / live.
- **`npm run judge-demo`:** offline simulated scenarios (success, rejection,
  app-revert, attribution, quota protection) plus clearly labeled historical
  Account B control evidence. No broadcasts.
- **Tests:** 36 → **74** (+38: nonce manager, adapters, same-block
  attribution, broadcast states, RPC failures, malformed 0x53 inputs,
  CLI gate, judge-demo). Coverage tooling added (`npm run coverage`,
  `@vitest/coverage-v8`): lines 80.29%, statements 79.15%, functions 74.54%,
  branches 67.11% at release time.
- **Docs:** new `docs/ARCHITECTURE.md`, `docs/SECURITY.md`,
  `docs/PROTOCOL.md`, `docs/VERIFICATION.md`, `docs/FEE-ATTRIBUTION.md`;
  README gains judge-demo + verification-mode notes and documentation links;
  `SUBMISSION_PROOF.md` labeled historical (generated by v1.1.0
  `8335bf3f…`, evidence unchanged).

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
- `AUDIT.md` added: verification summary (compliance PASS, protocol/code
  PASS 8.8/10, Critical 0 · High 0) with live-execution results and the
  v1.1.2 remediation record. (Early wording described this as an independent
  audit; that characterization was later withdrawn in v1.1.4 — it was
  AI-assisted in-session verification, not a nameable outside reviewer, and
  the file was removed.)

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
