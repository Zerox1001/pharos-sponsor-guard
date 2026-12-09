# Submission Boundary & Fee Attribution Proof — `pharos-sponsor-guard`

- **Track:** Track 2 — Reusable Preflight Guard, Fee-Attribution Parser & Pool Monitor (CLI + TypeScript SDK)
- **Mode:** `LIVE`
- **Generated:** 2026-12-09T17:20:45.702Z
- **Network:** Pharos Atlantic Testnet (Chain ID `688689`)
- **Block Range:** `#34266139` -> `#34266219`
- **ChallengeSponsor:** [`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B)
- **ReferenceApp:** [`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983)
- **SponsorRegistry:** [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5)
- **Summary:** `6/6` cases passed | Account B Control: `PASS`

## 1. Confirmed On-Chain Transactions & Boundary Evidence

| Boundary / Case | Preflight | Tx Type | Status | Sender | Actual Fee | Fee Bearer | Explorer Link |
| :--- | :---: | :---: | :---: | :--- | ---: | :--- | :--- |
| **A1_IDENTITY_SPOOF** | `BLOCK` | `0x53` | REVERTED | `0xEfE928df...` | `0.00002898 PROS` | `SENDER_ORDINARY_BALANCE` | [`0xc71187b03b...`](https://atlantic.pharosscan.xyz/tx/0xc71187b03b433d22ec43976e0a4e4447ffd06244a336657c56fdff64e0969200) |
| **A2_CALL_ISOLATION** | `BLOCK` | `0x53` | REVERTED | `0x6b176265...` | `0.000027399 PROS` | `SENDER_ORDINARY_BALANCE` | [`0x79086b6917...`](https://atlantic.pharosscan.xyz/tx/0x79086b6917efbd86919a3aa0f2e40aa871932fdecb86dc74b6a8b9be036ab1c9) |
| **B1_SPONSORED_SUCCESS** | `ALLOW` | `0x53` | SUCCESS | `0x6b176265...` | `0.000034266 PROS` | `SPONSOR_VAULT` | [`0xb388f8a308...`](https://atlantic.pharosscan.xyz/tx/0xb388f8a308d7e59724017570588f2a45cf381e053c555be3b18751e08f43464a) |
| **B2_APP_REVERT_ATTRIBUTION** | `BLOCK` | `0x53` | REVERTED | `0x6b176265...` | `0.000034233 PROS` | `SPONSOR_VAULT` | [`0xe40e8409e4...`](https://atlantic.pharosscan.xyz/tx/0xe40e8409e4cbecee879d904a4113deda0054727cb7e7e1c41f04a82ca4ec6a1f) |
| **B3_SELF_PAID_DIRECT_WILLPAY** | `ALLOW` | `0x2` | SUCCESS | `0x6b176265...` | `0.000030319 PROS` | `SENDER_ORDINARY_BALANCE` | [`0x2ee7a84c13...`](https://atlantic.pharosscan.xyz/tx/0x2ee7a84c13bdf6f0194e939a82853aab23fde249a03563639caab88eebfe0ffd) |
| **B4_ACCOUNT_B_CONTROL** | `ALLOW` | `0x53` | SUCCESS | `0x795F5Bb6...` | `0.000034266 PROS` | `SPONSOR_VAULT` | [`0xdd52d5e49e...`](https://atlantic.pharosscan.xyz/tx/0xdd52d5e49eb360598f3f8c99d56d4cfee24d66d1920f73f63217d907ef5a8a28) |

## 2. ChallengeSponsor `remainingBudgetWei` Before & After

| Role | Address | Start Block | Initial Budget | End Block | Final Budget |
| :--- | :--- | ---: | ---: | ---: | ---: |
| Account A (Experiments) | `0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf` | `#34266140` | `0.02 PROS` | `#34266224` | `0.01934 PROS` |
| Account B (Control) | `0x795F5Bb699f7248D5ADb818b152543be7ECceb2b` | `#34266140` | `0.01 PROS` | `#34266225` | `0.00967 PROS` |
| Account C (Zero-Quota) | `0xEfE928df91bd730b25C065bcf1cC533E25CE11b2` | `#34266141` | `0 PROS` | `#34266225` | `0 PROS` |

## 3. What Each Boundary Proves

1. **Boundary #1 — Identity & Call Isolation (`A1_IDENTITY_SPOOF`, `A2_CALL_ISOLATION`):**
   - Preflight Guard catches both Account C's spoofed `payerData` (`InsufficientBudget`) and Account A's tampered `value = 1 wei` (`NonZeroValue`) before broadcast.
   - On-chain execution confirms `ChallengeSponsor.willPay` declines both, zero `QuotaReserved` events are emitted, Account A's `remainingBudgetWei` is untouched, and the sender pays gas directly.
2. **Boundary #2 — Revert-Drain Prevention & Fee Attribution (`B2_APP_REVERT_ATTRIBUTION`, `B3_SELF_PAID_DIRECT_WILLPAY`):**
   - Preflight Guard flags `ReferenceApp.run(0)` as `BLOCK (REVERT-DRAIN RISK)` even though `ChallengeSponsor.willPay` returns `true`.
   - On-chain execution proves the revert still deducts Account A's sponsor quota and bills the sponsor vault (`senderOrdinaryDeltaWei == 0`), contrasted directly against self-paid EIP-1559 tx `B3_SELF_PAID_DIRECT_WILLPAY`.
3. **Clean Control Transaction (`B4_ACCOUNT_B_CONTROL`):**
   - Account B executes a clean sponsored `0x53` call to `ReferenceApp.run(1)` with `0 PROS` sender balance deduction, proving Account B's quota remained isolated from all A/C experiments.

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
