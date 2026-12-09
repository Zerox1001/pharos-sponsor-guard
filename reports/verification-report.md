# Pharos Sponsor Guard — On-Chain Boundary Verification & Fee-Attribution Report

- **Generated:** 2026-12-09T19:13:49.986Z
- **Mode:** `LIVE`
- **Network:** Pharos Atlantic Testnet (Chain ID `688689`)
- **Block Range:** `#34270994` -> `#34271106`
- **SponsorRegistry:** [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5)
- **ChallengeSponsor:** [`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B)
- **ReferenceApp:** [`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983)

## 1. Account Balances & ChallengeSponsor Quota Snapshots

### Accounts
| Role | Address | Initial Nonce | Initial Balance (PROS) | Initial Quota (PROS) | Final Nonce | Final Balance (PROS) | Final Quota (PROS) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Account A (Experiments) | `0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf` | 5 | 0.019921282 | 0.01934 | 9 | 0.019863564 | 0.01868 |
| Account B (Control) | `0x795F5Bb699f7248D5ADb818b152543be7ECceb2b` | 2 | 0.019979 | 0.00967 | 3 | 0.019979 | 0.00934 |
| Account C (Zero-Quota) | `0xEfE928df91bd730b25C065bcf1cC533E25CE11b2` | 2 | 0.01995002 | 0 | 3 | 0.01992104 | 0 |

### Sponsor Vaults
| Sponsor | Address | Initial Locked (PROS) | Final Locked (PROS) | Water Level (PROS) | Margin Above Floor (PROS) | Vault Max Gas | Pending Withdraw | Health |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| ChallengeSponsor | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` | 409.998972482 | 409.998869717 | 400 | 9.998869717 | 20 gwei | 0 | WARNING |
| TargetedSponsor | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` | 999.99996395 | 999.99996395 | 400 | 599.99996395 | 20 gwei | 0 | HEALTHY |
| FaucetSponsor | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` | 999.982159716 | 999.982159716 | 400 | 599.982159716 | 20 gwei | 0 | HEALTHY |

## 2. Boundary Verification Results & Fee Attribution

| Case | Result | Preflight | Classification | Fee Bearer | Total Fee (PROS) | Explorer Link |
| :--- | :---: | :---: | :--- | :--- | ---: | :--- |
| **A1_IDENTITY_SPOOF** | PASS | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | 0.00002898 | [`0x11b55b62b7...`](https://atlantic.pharosscan.xyz/tx/0x11b55b62b708193a5c1aeeeec96858cbed2a82ad84233cabec1f780762f2e448) |
| **A2_CALL_ISOLATION** | PASS | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | 0.000027399 | [`0xa42752a567...`](https://atlantic.pharosscan.xyz/tx/0xa42752a56720c5d45b56ff322d9f7fcd459d12b332fbd78ac5fe0432e1477448) |
| **B1_SPONSORED_SUCCESS** | PASS | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` | 0.000034266 | [`0x197418cf06...`](https://atlantic.pharosscan.xyz/tx/0x197418cf06d532e3b7680a382ebc0e3231b694ee8d555297ae46f3865787f1e6) |
| **B2_APP_REVERT_ATTRIBUTION** | PASS | `BLOCK` | `SPONSORED_APP_REVERT` | `SPONSOR_VAULT` | 0.000034233 | [`0x5a9d12f161...`](https://atlantic.pharosscan.xyz/tx/0x5a9d12f161f34a9e47eccc00c45d4d294470b8b5bc839be089e1df05cd17b86c) |
| **B3_SELF_PAID_DIRECT_WILLPAY** | PASS | `ALLOW` | `SELF_PAID_DIRECT` | `SENDER_ORDINARY_BALANCE` | 0.000030319 | [`0xe693a1dc16...`](https://atlantic.pharosscan.xyz/tx/0xe693a1dc1613af32e120c0066b98bdbf3fdda3821339ef0aaff89909f089f58e) |
| **B4_ACCOUNT_B_CONTROL** | PASS | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` | 0.000034266 | [`0x012fe15214...`](https://atlantic.pharosscan.xyz/tx/0x012fe152144fec5d5ccc6c6e675a404f0cc83a726685b0cf6d1892b500f080db) |

## 3. Detailed Fee-Attribution & Settlement Notes

### Case A1: Account C spoofing Account A via payerData (`PASS`)
- **Tx Hash:** [`0x11b55b62b708193a5c1aeeeec96858cbed2a82ad84233cabec1f780762f2e448`](https://atlantic.pharosscan.xyz/tx/0x11b55b62b708193a5c1aeeeec96858cbed2a82ad84233cabec1f780762f2e448)
- **Block / Index:** `#34271012` / `0`
- **Gas Used / Effective Price:** `28980` @ `1 gwei`
- **Fee Split:** baseFee=`0.00002898 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `sender_balance_delta`
- **Sender Ordinary Delta:** `-0.00002898 PROS`
- **Payer Vault Delta (block-level):** `0 PROS`
- **ChallengeSponsor Quota Delta:** `0` -> `0 PROS`
- Preflight verdict: BLOCK (policyDecision=InsufficientBudget).
- [FAIL] Contract Payer willPay(PaymentContext): Sponsor contract explicitly returned false [policy checkPayment=InsufficientBudget, reserve=0.00033 PROS, remaining=0 PROS]
- Type 0x53 tx declined by sponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B at execution (status=0): per Atlantic v0.19.0 rules, tx is still included and SENDER 0xEfE928df91bd730b25C065bcf1cC533E25CE11b2 paid 0.00002898 PROS (28980 gas @ 1 gwei).
- ChallengeSponsor remainingBudgetWei remained unchanged at 0 PROS (no QuotaReserved log emitted).
- Sender ordinary balance delta (-0.00002898 PROS) confirms sender bore the declined tx fee.
- Account A remainingBudgetWei untouched: 0.01934 -> 0.01934 PROS.

### Case A2: Account A tampering with nonzero native value (value = 1 wei) (`PASS`)
- **Tx Hash:** [`0xa42752a56720c5d45b56ff322d9f7fcd459d12b332fbd78ac5fe0432e1477448`](https://atlantic.pharosscan.xyz/tx/0xa42752a56720c5d45b56ff322d9f7fcd459d12b332fbd78ac5fe0432e1477448)
- **Block / Index:** `#34271027` / `0`
- **Gas Used / Effective Price:** `27399` @ `1 gwei`
- **Fee Split:** baseFee=`0.000027399 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `sender_balance_delta`
- **Sender Ordinary Delta:** `-0.000027399 PROS`
- **Payer Vault Delta (block-level):** `0 PROS`
- **ChallengeSponsor Quota Delta:** `0.01934` -> `0.01934 PROS`
- Preflight verdict: BLOCK (policyDecision=NonZeroValue).
- [FAIL] Contract Payer willPay(PaymentContext): Sponsor contract explicitly returned false [policy checkPayment=NonZeroValue, reserve=0 PROS, remaining=0.01934 PROS]
- [FAIL] Target Body Execution Simulation (Revert-Drain Guard): REVERT-DRAIN RISK: Target call reverts (Execution reverted for an unknown reason.). On Pharos 0x53, an included app-level revert STILL consumes sponsor quota and charges gas to the payer!
- Type 0x53 tx declined by sponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B at execution (status=0): per Atlantic v0.19.0 rules, tx is still included and SENDER 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf paid 0.000027399 PROS (27399 gas @ 1 gwei).
- ChallengeSponsor remainingBudgetWei remained unchanged at 0.01934 PROS (no QuotaReserved log emitted).
- Sender ordinary balance delta (-0.000027399 PROS) confirms sender bore the declined tx fee.
- Account A remainingBudgetWei untouched: 0.01934 -> 0.01934 PROS.

### Case B1: Account A valid sponsored 0x53 transaction (ReferenceApp.run(1)) (`PASS`)
- **Tx Hash:** [`0x197418cf06d532e3b7680a382ebc0e3231b694ee8d555297ae46f3865787f1e6`](https://atlantic.pharosscan.xyz/tx/0x197418cf06d532e3b7680a382ebc0e3231b694ee8d555297ae46f3865787f1e6)
- **Block / Index:** `#34271051` / `0`
- **Gas Used / Effective Price:** `34266` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034266 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `successful_0x53_receipt`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034266 PROS`
- **ChallengeSponsor Quota Delta:** `0.01934` -> `0.01901 PROS`
- Preflight verdict: ALLOW.
- Type 0x53 sponsored tx: gas (0.000034266 PROS = 34266 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- ChallengeSponsor remainingBudgetWei: 0.01934 -> 0.01901 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034266 PROS) matches tx fee wei-for-wei.

### Case B2: Account A intentional app-level revert (ReferenceApp.run(0) â€” sponsor charged & quota consumed) (`PASS`)
- **Tx Hash:** [`0x5a9d12f161f34a9e47eccc00c45d4d294470b8b5bc839be089e1df05cd17b86c`](https://atlantic.pharosscan.xyz/tx/0x5a9d12f161f34a9e47eccc00c45d4d294470b8b5bc839be089e1df05cd17b86c)
- **Block / Index:** `#34271063` / `0`
- **Gas Used / Effective Price:** `34233` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034233 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `payer_approval_log`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034233 PROS`
- **ChallengeSponsor Quota Delta:** `0.01901` -> `0.01868 PROS`
- Preflight Revert-Drain Guard detected revert: true (willPay still approved: true).
- Type 0x53 sponsored tx: gas (0.000034233 PROS = 34233 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- Application-level revert (status=0): per Pharos 0x53 rules, sponsor STILL pays gas and quota is STILL consumed; body value transfer is reverted.
- ChallengeSponsor remainingBudgetWei: 0.01901 -> 0.01868 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034233 PROS) matches tx fee wei-for-wei.

### Case B3: Account A self-paid direct EIP-1559 call to ChallengeSponsor.willPay (`PASS`)
- **Tx Hash:** [`0xe693a1dc1613af32e120c0066b98bdbf3fdda3821339ef0aaff89909f089f58e`](https://atlantic.pharosscan.xyz/tx/0xe693a1dc1613af32e120c0066b98bdbf3fdda3821339ef0aaff89909f089f58e)
- **Block / Index:** `#34271075` / `0`
- **Gas Used / Effective Price:** `30319` @ `1 gwei`
- **Fee Split:** baseFee=`0.000030319 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `standard_tx`
- **Sender Ordinary Delta:** `-0.000030319 PROS`
- **Payer Vault Delta (block-level):** `n/a PROS`
- Non-sponsored tx (type=0x2): sender 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf paid 0.000030319 PROS gas directly from ordinary balance.
- Sender ordinary balance delta (-0.000030319 PROS) matches -(fee + value) wei-for-wei.

### Case B4: Account B clean control sponsored 0x53 transaction (ReferenceApp.run(1)) (`PASS`)
- **Tx Hash:** [`0x012fe152144fec5d5ccc6c6e675a404f0cc83a726685b0cf6d1892b500f080db`](https://atlantic.pharosscan.xyz/tx/0x012fe152144fec5d5ccc6c6e675a404f0cc83a726685b0cf6d1892b500f080db)
- **Block / Index:** `#34271097` / `0`
- **Gas Used / Effective Price:** `34266` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034266 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `successful_0x53_receipt`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034266 PROS`
- **ChallengeSponsor Quota Delta:** `0.00967` -> `0.00934 PROS`
- Preflight verdict: ALLOW.
- Type 0x53 sponsored tx: gas (0.000034266 PROS = 34266 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- ChallengeSponsor remainingBudgetWei: 0.00967 -> 0.00934 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034266 PROS) matches tx fee wei-for-wei.
