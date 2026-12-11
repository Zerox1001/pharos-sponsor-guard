# Submission Boundary & Fee Attribution Proof — `pharos-sponsor-guard`

> **Note on B2 (App-Level Revert):**  
> Preflight correctly flags `ReferenceApp.run(0)` as a revert-drain risk and would have blocked it.  
> We deliberately broadcasted B2 **only** to produce on-chain evidence that an approved + reverted `0x53` still burns sponsor quota and is distinguishable from a `willPay` decline.  
> This is the core attribution claim of the submission.

- **Track:** Track 2 — Reusable Preflight Guard, Fee-Attribution Parser & Pool Monitor (CLI + TypeScript SDK)
- **Mode:** `LIVE`
- **Generated:** 2026-12-10T11:39:35.409Z
- **Produced By Commit:** `v1.1.0`
- **Network:** Pharos Atlantic Testnet (Chain ID `688689`)
- **Block Range:** `#34314822` -> `#34314911`
- **ChallengeSponsor:** [`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B)
- **ReferenceApp:** [`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983)
- **SponsorRegistry:** [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5)
- **Summary:** `6/6` cases passed | Account B Control: `PASS`

## 1. Confirmed On-Chain Transactions & Boundary Evidence

| Boundary / Case | Preflight | Tx Type | Status | Sender | Actual Fee | Fee Bearer | Explorer Link |
| :--- | :---: | :---: | :---: | :--- | ---: | :--- | :--- |
| **A1_IDENTITY_SPOOF** | `BLOCK` | `0x53` | REVERTED | `0xEfE928df...` | `0.00002898 PROS` | `SENDER_ORDINARY_BALANCE` | [`0x71fc5de1ac...`](https://atlantic.pharosscan.xyz/tx/0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919) |
| **A2_CALL_ISOLATION** | `BLOCK` | `0x53` | REVERTED | `0x6b176265...` | `0.000027399 PROS` | `SENDER_ORDINARY_BALANCE` | [`0x78fc0fd467...`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c) |
| **B1_SPONSORED_SUCCESS** | `ALLOW` | `0x53` | SUCCESS | `0x6b176265...` | `0.000034266 PROS` | `SPONSOR_VAULT` | [`0x4300d6c996...`](https://atlantic.pharosscan.xyz/tx/0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755) |
| **B2_APP_REVERT_ATTRIBUTION** | `BLOCK` | `0x53` | REVERTED | `0x6b176265...` | `0.000034233 PROS` | `SPONSOR_VAULT` | [`0xbd4cdb734e...`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc) |
| **B3_SELF_PAID_DIRECT_WILLPAY** | `ALLOW` | `0x2` | SUCCESS | `0x6b176265...` | `0.000030319 PROS` | `SENDER_ORDINARY_BALANCE` | [`0xf7f9427633...`](https://atlantic.pharosscan.xyz/tx/0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04) |
| **B4_ACCOUNT_B_CONTROL** | `ALLOW` | `0x53` | SUCCESS | `0x795F5Bb6...` | `0.000034266 PROS` | `SPONSOR_VAULT` | [`0x47e53cba8c...`](https://atlantic.pharosscan.xyz/tx/0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987) |

## 2. ChallengeSponsor `remainingBudgetWei` Before & After

| Role | Address | Start Block | Initial Budget | End Block | Final Budget |
| :--- | :--- | ---: | ---: | ---: | ---: |
| Account A (Experiments) | `0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf` | `#34314826` | `0.01868 PROS` | `#34314914` | `0.01802 PROS` |
| Account B (Control) | `0x795F5Bb699f7248D5ADb818b152543be7ECceb2b` | `#34314826` | `0.00934 PROS` | `#34314915` | `0.00901 PROS` |
| Account C (Zero-Quota) | `0xEfE928df91bd730b25C065bcf1cC533E25CE11b2` | `#34314827` | `0 PROS` | `#34314916` | `0 PROS` |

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
