# Independent Audit Summary — pharos-sponsor-guard

Independent review performed 10 December 2026 by an external auditor with no
authorship stake in this codebase. Scope: full source read of the submitted
tag, line-by-line protocol comparison against the starter kit
(`ChallengeSponsor.sol`, `ISponsor.sol`, `SPONSOR_POLICY_NOTES.md`, agent
`SKILL.md`) and the official Pharos `sponsored_transaction.md` test vector,
plus live re-execution of every CLI surface against Pharos Atlantic RPC
(chain ID `688689`). No private keys were requested or received at any point.

## Submission compliance — PASS (9/10 at v1.1.1, no disqualifiers)

- Tag `v1.1.1` resolved exactly to the submitted commit; repo public.
- All 6 proof transaction hashes re-fetched live from the Atlantic public RPC:
  types, statuses, senders, gasUsed, effectiveGasPrice, and
  `QuotaReserved` log presence/absence match `SUBMISSION_PROOF.md` to the wei.
- Budget arithmetic closes: 0.00033 PROS reserve per approved call
  (150,000 gas × 2.2 gwei); A −2 reservations, B −1 (control only), C unchanged.
- Both required boundaries exceed the minimum, with on-chain evidence
  (receipts + `remainingBudgetWei` before/after at stated blocks); the Account
  B control is successful and correctly not counted as a boundary.
- No private keys, `.env` files, or hardcoded key assignments in any tagged
  tree (v1.0.0 / v1.1.0 / v1.1.1 scanned).

## Code & protocol audit — PASS (8.8/10)

- **Critical 0 · High 0 · Medium 4 · Low 14 · Info 4** at v1.1.1.
- Protocol surface verified correct: 8-field `PaymentContext` order and
  selector `0x1e0cf379`, strict canonical-bool `willPay` return, decision enum
  and `QuotaReserved` event matching the deployed `ChallengeSponsor`,
  reserve-vs-settlement model, water level `20B × maxGasPriceOf`, 0x53 codec
  matching the official spec vector bit-for-bit.
- Security strengths confirmed: default-deny `guardedSend`, vault must PASS
  even under `allowWarn`, `txHash` preserved on post-broadcast receipt
  failure, attribution refuses to guess (`SPONSORED_UNRESOLVED`).

## Auditor live executions (independent of submitter claims)

| Surface | Result |
|---|---|
| `npm ci` / `npm test` / `npm run build` | clean / all pass / clean |
| `npm run secret-scan` | PASS, 0 leaks |
| `monitor` | ChallengeSponsor correctly WARNING (margin 9.997 PROS) |
| `budget` A/B/C | matches proof finals (A 0.01802, B 0.00901, C 0) |
| `attribute` ×6 standalone | 6/6 correct classifications |
| `preflight` B `run(1)` / B `run(0)` / C / A `value=1` | ALLOW / BLOCK `ZeroInput()` / BLOCK `InsufficientBudget` / BLOCK `NonZeroValue` |
| Relayer example, offline demo | correct live / correct mocked |

## Remediation in v1.1.2 / v1.1.3

All Medium and Low findings were addressed in `v1.1.2` (key-less dry-run
seeding, attribution contradiction handling, secret-scan hardening,
payer-aware gas estimation, and fourteen low-severity items — see
`CHANGELOG.md`), then re-verified: 32/32 tests pass, build and secret-scan
clean, key-less `--dry-run` 5/5 exit 0, and live preflight/attribution
classifications unchanged. `v1.1.3` adds this file, the README judge-verification
block, and terminal screenshots captured from live Atlantic RPC output.
The live v1.1.0 proof evidence is unchanged and remains valid.
