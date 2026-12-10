# Pharos Sponsor Guard — On-Chain Boundary Verification & Fee-Attribution Report

- **Generated:** 2026-12-10T11:39:35.409Z
- **Mode:** `LIVE`
- **Network:** Pharos Atlantic Testnet (Chain ID `688689`)
- **Block Range:** `#34314822` -> `#34314911`
- **SponsorRegistry:** [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5)
- **ChallengeSponsor:** [`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B)
- **ReferenceApp:** [`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983)

## 1. Account Balances & ChallengeSponsor Quota Snapshots

### Accounts
| Role | Address | Initial Nonce | Initial Balance (PROS) | Initial Quota (PROS) | Final Nonce | Final Balance (PROS) | Final Quota (PROS) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Account A (Experiments) | `0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf` | 9 | 0.019863564 | 0.01868 | 13 | 0.019805846 | 0.01802 |
| Account B (Control) | `0x795F5Bb699f7248D5ADb818b152543be7ECceb2b` | 3 | 0.019979 | 0.00934 | 4 | 0.019979 | 0.00901 |
| Account C (Zero-Quota) | `0xEfE928df91bd730b25C065bcf1cC533E25CE11b2` | 3 | 0.01992104 | 0 | 4 | 0.01989206 | 0 |

### Sponsor Vaults
| Sponsor | Address | Initial Locked (PROS) | Final Locked (PROS) | Water Level (PROS) | Margin Above Floor (PROS) | Vault Max Gas | Pending Withdraw | Health |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| ChallengeSponsor | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` | 409.997739335 | 409.997533838 | 400 | 9.997533838 | 20 gwei | 0 | WARNING |
| TargetedSponsor | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` | 999.99996395 | 999.99996395 | 400 | 599.99996395 | 20 gwei | 0 | HEALTHY |
| FaucetSponsor | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` | 999.96934435 | 999.96934435 | 400 | 599.96934435 | 20 gwei | 0 | HEALTHY |

## 2. Boundary Verification Results & Fee Attribution

| Case | Result | Preflight | Classification | Fee Bearer | Total Fee (PROS) | Explorer Link |
| :--- | :---: | :---: | :--- | :--- | ---: | :--- |
| **A1_IDENTITY_SPOOF** | PASS | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | 0.00002898 | [`0x71fc5de1ac...`](https://atlantic.pharosscan.xyz/tx/0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919) |
| **A2_CALL_ISOLATION** | PASS | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | 0.000027399 | [`0x78fc0fd467...`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c) |
| **B1_SPONSORED_SUCCESS** | PASS | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` | 0.000034266 | [`0x4300d6c996...`](https://atlantic.pharosscan.xyz/tx/0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755) |
| **B2_APP_REVERT_ATTRIBUTION** | PASS | `BLOCK` | `SPONSORED_APP_REVERT` | `SPONSOR_VAULT` | 0.000034233 | [`0xbd4cdb734e...`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc) |
| **B3_SELF_PAID_DIRECT_WILLPAY** | PASS | `ALLOW` | `SELF_PAID_DIRECT` | `SENDER_ORDINARY_BALANCE` | 0.000030319 | [`0xf7f9427633...`](https://atlantic.pharosscan.xyz/tx/0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04) |
| **B4_ACCOUNT_B_CONTROL** | PASS | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` | 0.000034266 | [`0x47e53cba8c...`](https://atlantic.pharosscan.xyz/tx/0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987) |

## 3. Detailed Fee-Attribution & Settlement Notes

### Case A1: Account C spoofing Account A via payerData (`PASS`)
- **Tx Hash:** [`0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919`](https://atlantic.pharosscan.xyz/tx/0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919)
- **Block / Index:** `#34314836` / `1`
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
- Account A remainingBudgetWei untouched: 0.01868 -> 0.01868 PROS.

### Case A2: Account A tampering with nonzero native value (value = 1 wei) (`PASS`)
- **Tx Hash:** [`0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c)
- **Block / Index:** `#34314854` / `0`
- **Gas Used / Effective Price:** `27399` @ `1 gwei`
- **Fee Split:** baseFee=`0.000027399 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `sender_balance_delta`
- **Sender Ordinary Delta:** `-0.000027399 PROS`
- **Payer Vault Delta (block-level):** `0 PROS`
- **ChallengeSponsor Quota Delta:** `0.01868` -> `0.01868 PROS`
- Preflight verdict: BLOCK (policyDecision=NonZeroValue).
- [FAIL] Contract Payer willPay(PaymentContext): Sponsor contract explicitly returned false [policy checkPayment=NonZeroValue, reserve=0 PROS, remaining=0.01868 PROS]
- [FAIL] Target Body Execution Simulation (Revert-Drain Guard): REVERT-DRAIN RISK: Target call reverts (Execution reverted for an unknown reason.). On Pharos 0x53, an included app-level revert STILL consumes sponsor quota and charges gas to the payer!
- Type 0x53 tx declined by sponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B at execution (status=0): per Atlantic v0.19.0 rules, tx is still included and SENDER 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf paid 0.000027399 PROS (27399 gas @ 1 gwei).
- ChallengeSponsor remainingBudgetWei remained unchanged at 0.01868 PROS (no QuotaReserved log emitted).
- Sender ordinary balance delta (-0.000027399 PROS) confirms sender bore the declined tx fee.
- Account A remainingBudgetWei untouched: 0.01868 -> 0.01868 PROS.

### Case B1: Account A valid sponsored 0x53 transaction (ReferenceApp.run(1)) (`PASS`)
- **Tx Hash:** [`0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755`](https://atlantic.pharosscan.xyz/tx/0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755)
- **Block / Index:** `#34314872` / `0`
- **Gas Used / Effective Price:** `34266` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034266 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `successful_0x53_receipt`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034266 PROS`
- **ChallengeSponsor Quota Delta:** `0.01868` -> `0.01835 PROS`
- Preflight verdict: ALLOW.
- Type 0x53 sponsored tx: gas (0.000034266 PROS = 34266 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- ChallengeSponsor remainingBudgetWei: 0.01868 -> 0.01835 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034266 PROS) matches tx fee wei-for-wei.

### Case B2: Account A intentional app-level revert (ReferenceApp.run(0) — sponsor charged & quota consumed) (`PASS`)
- **Tx Hash:** [`0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc)
- **Block / Index:** `#34314883` / `0`
- **Gas Used / Effective Price:** `34233` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034233 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `payer_approval_log`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034233 PROS`
- **ChallengeSponsor Quota Delta:** `0.01835` -> `0.01802 PROS`
- Preflight Revert-Drain Guard detected revert: true (willPay still approved: true).
- Type 0x53 sponsored tx: gas (0.000034233 PROS = 34233 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- Application-level revert (status=0): per Pharos 0x53 rules, sponsor STILL pays gas and quota is STILL consumed; body value transfer is reverted.
- ChallengeSponsor remainingBudgetWei: 0.01835 -> 0.01802 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034233 PROS) matches tx fee wei-for-wei.

### Case B3: Account A self-paid direct EIP-1559 call to ChallengeSponsor.willPay (`PASS`)
- **Tx Hash:** [`0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04`](https://atlantic.pharosscan.xyz/tx/0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04)
- **Block / Index:** `#34314897` / `0`
- **Gas Used / Effective Price:** `30319` @ `1 gwei`
- **Fee Split:** baseFee=`0.000030319 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `standard_tx`
- **Sender Ordinary Delta:** `-0.000030319 PROS`
- **Payer Vault Delta (block-level):** `n/a PROS`
- Non-sponsored tx (type=0x2): sender 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf paid 0.000030319 PROS gas directly from ordinary balance.
- Sender ordinary balance delta (-0.000030319 PROS) matches -(fee + value) wei-for-wei.

### Case B4: Account B clean control sponsored 0x53 transaction (ReferenceApp.run(1)) (`PASS`)
- **Tx Hash:** [`0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987`](https://atlantic.pharosscan.xyz/tx/0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987)
- **Block / Index:** `#34314907` / `0`
- **Gas Used / Effective Price:** `34266` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034266 PROS`, priorityFee=`0 PROS`
- **Decision Source:** `successful_0x53_receipt`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034266 PROS`
- **ChallengeSponsor Quota Delta:** `0.00934` -> `0.00901 PROS`
- Preflight verdict: ALLOW.
- Type 0x53 sponsored tx: gas (0.000034266 PROS = 34266 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- ChallengeSponsor remainingBudgetWei: 0.00934 -> 0.00901 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034266 PROS) matches tx fee wei-for-wei.
