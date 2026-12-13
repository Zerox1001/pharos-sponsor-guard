# Preflight Prediction (dry-run) — `pharos-sponsor-guard`

- **Track:** Track 2 — Reusable Preflight Guard, Fee-Attribution Parser & Pool Monitor (CLI + TypeScript SDK)
- **Mode:** `DRY_RUN` — no transactions broadcast, no quota spent; statuses are preflight predictions
- **Generated:** 2026-12-13T13:23:43.174Z (time of this run — not a transaction timestamp)
- **Produced By:** `v1.1.10`
- **Network:** Pharos Atlantic Testnet (Chain ID `688689`)
- **Blocks observed:** `#34564020` -> `#34564029`
- **ChallengeSponsor:** [`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B)
- **ReferenceApp:** [`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983)
- **SponsorRegistry:** [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5)
- **Summary:** `PASS 5 · FAIL 0 · INCONCLUSIVE 0 · NOT_EXECUTED 0 — 5 case(s)` | Account B Control: `PASS`

## 1. Predicted Outcomes (dry-run — no transactions broadcast)

| Boundary / Case | Preflight | Tx Type | Status | Sender | Actual Fee | Fee Bearer | Explorer Link |
| :--- | :---: | :---: | :---: | :--- | ---: | :--- | :--- |
| **A1_IDENTITY_SPOOF** | `BLOCK` | `—` | NOT OBSERVED | — | `UNKNOWN` | `UNKNOWN` | — |
| **A2_CALL_ISOLATION** | `BLOCK` | `—` | NOT OBSERVED | — | `UNKNOWN` | `UNKNOWN` | — |
| **B1_SPONSORED_SUCCESS** | `ALLOW` | `—` | NOT OBSERVED | — | `UNKNOWN` | `UNKNOWN` | — |
| **B2_APP_REVERT_ATTRIBUTION** | `BLOCK` | `—` | NOT OBSERVED | — | `UNKNOWN` | `UNKNOWN` | — |
| **B4_ACCOUNT_B_CONTROL** | `ALLOW` | `—` | NOT OBSERVED | — | `UNKNOWN` | `UNKNOWN` | — |

## 2. ChallengeSponsor `remainingBudgetWei` Before & After

| Role | Address | Start Block | Initial Budget | End Block | Final Budget |
| :--- | :--- | ---: | ---: | ---: | ---: |
| Account A (Experiments) | `0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf` | `#34564021` | `0.01802 PROS` | `#34564029` | `0.01802 PROS` |
| Account B (Control) | `0x795F5Bb699f7248D5ADb818b152543be7ECceb2b` | `#34564022` | `0.00901 PROS` | `#34564029` | `0.00901 PROS` |
| Account C (Zero-Quota) | `0xEfE928df91bd730b25C065bcf1cC533E25CE11b2` | `#34564022` | `0 PROS` | `#34564029` | `0 PROS` |

## 3. Predicted Outcomes

- **Boundary #1 — Identity & Call Isolation (`A1_IDENTITY_SPOOF`, `A2_CALL_ISOLATION`) (`DRY_RUN PASS`):** Preflight predictions matched for `A1_IDENTITY_SPOOF`, `A2_CALL_ISOLATION` (no on-chain transactions broadcast; on-chain outcomes `NOT_EXECUTED`).
- **Boundary #2 — Revert-Drain Prevention & Fee Attribution (`B2_APP_REVERT_ATTRIBUTION`, `B3_SELF_PAID_DIRECT_WILLPAY`) (`DRY_RUN PASS`):** Preflight predictions matched for `B2_APP_REVERT_ATTRIBUTION` (no on-chain transactions broadcast; on-chain outcomes `NOT_EXECUTED`).
- **Clean Control Transaction (`B4_ACCOUNT_B_CONTROL`) (`DRY_RUN PASS`):** Preflight predictions matched for `B4_ACCOUNT_B_CONTROL` (no on-chain transactions broadcast; on-chain outcomes `NOT_EXECUTED`).

## 4. Reproduction

Keyless — no private keys, no funded wallets, no quota spent (all a judge needs):

```bash
npm ci
npm test
npm run judge-demo                      # offline: simulated scenarios, labelled
npm run verify-historical -- --offline  # offline: replay of the version-controlled evidence fixture
npm run verify-historical               # read-only: re-verify the historical transactions against the chain
npm run verify -- --dry-run             # read-only: preflight predictions against live budgets
```

Optional live verification — **not needed for evaluation**. It broadcasts transactions and spends sponsor quota; it needs the holder's A/B/C test keys in a local `.env` and an explicit confirmation:

```bash
npm run verify -- --confirm-live
```

The immutable historical evidence (v1.1.0) is `SUBMISSION_PROOF.md` and `reports/verification-report.*`; this tool never overwrites those files.

Machine-readable copy of this report: [JSON](reports/dry-run-report.json) · [Markdown](reports/dry-run-report.md).
