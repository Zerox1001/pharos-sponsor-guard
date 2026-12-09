# Submission Boundary & Fee Attribution Proof — `pharos-sponsor-guard`

- **Track:** Track 2 — Reusable Preflight Guard, Fee-Attribution Parser & Pool Monitor (CLI + TypeScript SDK)
- **Mode:** `LIVE`
- **Generated:** 2026-12-09T19:13:49.986Z
- **Network:** Pharos Atlantic Testnet (Chain ID `688689`)
- **Block Range:** `#34270994` -> `#34271106`
- **ChallengeSponsor:** [`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B)
- **ReferenceApp:** [`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983)
- **SponsorRegistry:** [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5)
- **Summary:** `6/6` cases passed | Account B Control: `PASS`

## 1. Confirmed On-Chain Transactions & Boundary Evidence

| Boundary / Case | Preflight | Tx Type | Status | Sender | Actual Fee | Fee Bearer | Explorer Link |
| :--- | :---: | :---: | :---: | :--- | ---: | :--- | :--- |
| **A1_IDENTITY_SPOOF** | `BLOCK` | `0x53` | REVERTED | `0xEfE928df...` | `0.00002898 PROS` | `SENDER_ORDINARY_BALANCE` | [`0x11b55b62b7...`](https://atlantic.pharosscan.xyz/tx/0x11b55b62b708193a5c1aeeeec96858cbed2a82ad84233cabec1f780762f2e448) |
| **A2_CALL_ISOLATION** | `BLOCK` | `0x53` | REVERTED | `0x6b176265...` | `0.000027399 PROS` | `SENDER_ORDINARY_BALANCE` | [`0xa42752a567...`](https://atlantic.pharosscan.xyz/tx/0xa42752a56720c5d45b56ff322d9f7fcd459d12b332fbd78ac5fe0432e1477448) |
| **B1_SPONSORED_SUCCESS** | `ALLOW` | `0x53` | SUCCESS | `0x6b176265...` | `0.000034266 PROS` | `SPONSOR_VAULT` | [`0x197418cf06...`](https://atlantic.pharosscan.xyz/tx/0x197418cf06d532e3b7680a382ebc0e3231b694ee8d555297ae46f3865787f1e6) |
| **B2_APP_REVERT_ATTRIBUTION** | `BLOCK` | `0x53` | REVERTED | `0x6b176265...` | `0.000034233 PROS` | `SPONSOR_VAULT` | [`0x5a9d12f161...`](https://atlantic.pharosscan.xyz/tx/0x5a9d12f161f34a9e47eccc00c45d4d294470b8b5bc839be089e1df05cd17b86c) |
| **B3_SELF_PAID_DIRECT_WILLPAY** | `ALLOW` | `0x2` | SUCCESS | `0x6b176265...` | `0.000030319 PROS` | `SENDER_ORDINARY_BALANCE` | [`0xe693a1dc16...`](https://atlantic.pharosscan.xyz/tx/0xe693a1dc1613af32e120c0066b98bdbf3fdda3821339ef0aaff89909f089f58e) |
| **B4_ACCOUNT_B_CONTROL** | `ALLOW` | `0x53` | SUCCESS | `0x795F5Bb6...` | `0.000034266 PROS` | `SPONSOR_VAULT` | [`0x012fe15214...`](https://atlantic.pharosscan.xyz/tx/0x012fe152144fec5d5ccc6c6e675a404f0cc83a726685b0cf6d1892b500f080db) |

## 2. ChallengeSponsor `remainingBudgetWei` Before & After

| Role | Address | Start Block | Initial Budget | End Block | Final Budget |
| :--- | :--- | ---: | ---: | ---: | ---: |
| Account A (Experiments) | `0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf` | `#34271002` | `0.01934 PROS` | `#34271107` | `0.01868 PROS` |
| Account B (Control) | `0x795F5Bb699f7248D5ADb818b152543be7ECceb2b` | `#34271003` | `0.00967 PROS` | `#34271107` | `0.00934 PROS` |
| Account C (Zero-Quota) | `0xEfE928df91bd730b25C065bcf1cC533E25CE11b2` | `#34271005` | `0 PROS` | `#34271108` | `0 PROS` |

## 3. Observed Boundary Outcomes

- **Boundary #1 — Identity & Call Isolation (`A1_IDENTITY_SPOOF`, `A2_CALL_ISOLATION`) (`PASS`):** Preflight caught both Account C's spoofed `payerData` (`InsufficientBudget`) and Account A's tampered `value = 1 wei` (`NonZeroValue`). On-chain execution confirmed `ChallengeSponsor.willPay` declined both with zero `QuotaReserved` logs, Account A's `remainingBudgetWei` untouched, and the sender paying gas directly.
- **Boundary #2 — Revert-Drain Prevention & Fee Attribution (`B2_APP_REVERT_ATTRIBUTION`, `B3_SELF_PAID_DIRECT_WILLPAY`) (`PASS`):** Preflight flagged `ReferenceApp.run(0)` as `BLOCK (REVERT-DRAIN RISK: ZeroInput())` even though `willPay` returned `true`. On-chain execution proved the revert still deducted Account A's sponsor quota and billed the sponsor vault (`senderOrdinaryDeltaWei == 0`), contrasted against self-paid EIP-1559 tx `B3_SELF_PAID_DIRECT_WILLPAY`.
- **Clean Control Transaction (`B4_ACCOUNT_B_CONTROL`) (`PASS`):** Account B executed a clean sponsored `0x53` call to `ReferenceApp.run(1)` with `0 PROS` sender balance deduction, proving Account B's quota remained isolated from all A/C experiments.

## 4. Independent Reproduction Commands

```bash
cp .env.example .env   # Populate held-back A / B / C test keys (never commit .env)
npm ci
npm test
npm run build
npm run verify -- --dry-run   # Read-only preflight check (zero quota spent)
npm run verify                # Live on-chain verification against ChallengeSponsor
```

Full machine-readable evidence is saved in [reports/verification-report.json](reports/verification-report.json) and [reports/verification-report.md](reports/verification-report.md).
