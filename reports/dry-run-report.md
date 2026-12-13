# Pharos Sponsor Guard — Preflight Prediction Report (dry-run)

- **Generated:** 2026-12-13T13:23:43.174Z (time of this run — not a transaction timestamp)
- **Produced by:** `v1.1.10`
- **Mode:** `DRY_RUN`

> No transactions were broadcast and no quota was spent. Every status below describes a **preflight prediction** against live state; on-chain outcomes were `NOT_EXECUTED`.
- **Network:** Pharos Atlantic Testnet (Chain ID `688689`)
- **Blocks observed:** initial `#34564020` → final `#34564029`
- **Statuses:** PASS 5 · FAIL 0 · INCONCLUSIVE 0 · NOT_EXECUTED 0 — 5 case(s)
- **SponsorRegistry:** [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5)
- **ChallengeSponsor:** [`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B)
- **ReferenceApp:** [`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983)

Status meanings: `PASS` all mandatory assertions hold · `FAIL` a mandatory assertion is contradicted · `INCONCLUSIVE` required evidence was unavailable · `NOT_EXECUTED` the on-chain step was not performed in this mode.

## 1. Account Balances & ChallengeSponsor Quota Snapshots

### Accounts
| Role | Address | Initial Block | Initial Nonce | Initial Balance (PROS) | Initial Quota (PROS) | Final Block | Final Nonce | Final Balance (PROS) | Final Quota (PROS) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Account A (Experiments) | `0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf` | `#34564021` | 13 | 0.019805846 | 0.01802 | #34564029 | 13 | 0.019805846 | 0.01802 |
| Account B (Control) | `0x795F5Bb699f7248D5ADb818b152543be7ECceb2b` | `#34564022` | 4 | 0.019979 | 0.00901 | #34564029 | 4 | 0.019979 | 0.00901 |
| Account C (Zero-Quota) | `0xEfE928df91bd730b25C065bcf1cC533E25CE11b2` | `#34564022` | 4 | 0.01989206 | 0 | #34564029 | 4 | 0.01989206 | 0 |

### Sponsor Vaults
| Sponsor | Address | Initial Locked (PROS) | Final Locked (PROS) | Water Level (PROS) | Margin Above Floor (PROS) | Vault Max Gas | Pending Withdraw | Health |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| ChallengeSponsor | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` | 409.993388841 | 409.993388841 | 400 | 9.993388841 | 20 gwei | 0 | WARNING |
| TargetedSponsor | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` | 999.998693038 | 999.998693038 | 400 | 599.998693038 | 20 gwei | 0 | HEALTHY |
| FaucetSponsor | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` | 999.958218923 | 999.958218923 | 400 | 599.958218923 | 20 gwei | 0 | HEALTHY |

## 2. Case Results & Fee Attribution

| Case | Status | Preflight | Classification | Fee Bearer | Total Fee (PROS) | Explorer Link |
| :--- | :---: | :---: | :--- | :--- | ---: | :--- |
| **A1_IDENTITY_SPOOF** | PASS | `BLOCK` | `UNKNOWN` | `UNKNOWN` | UNKNOWN | NOT_EXECUTED |
| **A2_CALL_ISOLATION** | PASS | `BLOCK` | `UNKNOWN` | `UNKNOWN` | UNKNOWN | NOT_EXECUTED |
| **B1_SPONSORED_SUCCESS** | PASS | `ALLOW` | `UNKNOWN` | `UNKNOWN` | UNKNOWN | NOT_EXECUTED |
| **B2_APP_REVERT_ATTRIBUTION** | PASS | `BLOCK` | `UNKNOWN` | `UNKNOWN` | UNKNOWN | NOT_EXECUTED |
| **B4_ACCOUNT_B_CONTROL** | PASS | `ALLOW` | `UNKNOWN` | `UNKNOWN` | UNKNOWN | NOT_EXECUTED |

## 3. Assertions & Fee-Attribution Notes

### Case A1: Account C spoofing Account A via payerData (`PASS`)
- Preflight verdict: BLOCK (policyDecision=InsufficientBudget).
- [FAIL] Contract Payer willPay(PaymentContext): Sponsor contract explicitly returned false [policy checkPayment=InsufficientBudget, reserve=0.00033 PROS, remaining=0 PROS]
- **Assertions:**
  - `PASS` (mandatory) `preflight_block` — Preflight predicts BLOCK for the spoofed request (policy InsufficientBudget): expected —, observed unavailable
  - `NOT_EXECUTED` (optional) `onchain_outcome` — On-chain outcome: expected —, observed unavailable (no transaction is broadcast in this mode)

### Case A2: Account A tampering with nonzero native value (value = 1 wei) (`PASS`)
- Preflight verdict: BLOCK (policyDecision=NonZeroValue).
- [FAIL] Contract Payer willPay(PaymentContext): Sponsor contract explicitly returned false [policy checkPayment=NonZeroValue, reserve=0 PROS, remaining=0.01802 PROS]
- [FAIL] Target Body Execution Simulation (Revert-Drain Guard): REVERT-DRAIN RISK: Target call reverts (Execution reverted for an unknown reason.). On Pharos 0x53, an included app-level revert STILL consumes sponsor quota and charges gas to the payer!
- **Assertions:**
  - `PASS` (mandatory) `preflight_block` — Preflight predicts BLOCK for the tampered request (policy NonZeroValue): expected —, observed unavailable
  - `NOT_EXECUTED` (optional) `onchain_outcome` — On-chain outcome: expected —, observed unavailable (no transaction is broadcast in this mode)

### Case B1: Account A valid sponsored 0x53 transaction (ReferenceApp.run(1)) (`PASS`)
- Preflight verdict: ALLOW.
- **Assertions:**
  - `PASS` (mandatory) `preflight_allow` — Preflight decision is ALLOW for this transaction: expected —, observed unavailable
  - `NOT_EXECUTED` (optional) `onchain_outcome` — On-chain outcome: expected —, observed unavailable (no transaction is broadcast in this mode)

### Case B2: Account A intentional app-level revert (ReferenceApp.run(0) — sponsor charged & quota consumed) (`PASS`)
- Preflight Revert-Drain Guard detected revert: true (willPay still approved: true).
- **Assertions:**
  - `PASS` (mandatory) `preflight_detects_revert_drain` — Preflight identifies the predictable application revert: expected —, observed unavailable
  - `PASS` (mandatory) `preflight_sponsor_approves` — Sponsor policy would approve this request (willPay simulation): expected —, observed unavailable
  - `NOT_EXECUTED` (optional) `onchain_outcome` — On-chain outcome: expected —, observed unavailable (no transaction is broadcast in this mode)

### Case B4: Account B clean control sponsored 0x53 transaction (ReferenceApp.run(1)) (`PASS`)
- Preflight verdict: ALLOW.
- **Assertions:**
  - `PASS` (mandatory) `preflight_allow` — Preflight decision is ALLOW for this transaction: expected —, observed unavailable
  - `NOT_EXECUTED` (optional) `onchain_outcome` — On-chain outcome: expected —, observed unavailable (no transaction is broadcast in this mode)
