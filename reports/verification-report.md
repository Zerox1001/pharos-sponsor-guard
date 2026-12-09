# Pharos Sponsor Guard — On-Chain Boundary Verification & Fee-Attribution Report

- **Generated:** 2026-12-09T17:20:45.702Z
- **Mode:** `LIVE`
- **Network:** Pharos Atlantic Testnet (Chain ID `688689`)
- **Block Range:** `#34266139` -> `#34266219`
- **SponsorRegistry:** [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5)
- **ChallengeSponsor:** [`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B)
- **ReferenceApp:** [`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983)

## 1. Account Balances & ChallengeSponsor Quota Snapshots

### Accounts
| Role | Address | Initial Nonce | Initial Balance (PROS) | Initial Quota (PROS) | Final Nonce | Final Balance (PROS) | Final Quota (PROS) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Account A (Experiments) | `0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf` | 1 | 0.019979 | 0.02 | 5 | 0.019921282 | 0.01934 |
| Account B (Control) | `0x795F5Bb699f7248D5ADb818b152543be7ECceb2b` | 1 | 0.019979 | 0.01 | 2 | 0.019979 | 0.00967 |
| Account C (Zero-Quota) | `0xEfE928df91bd730b25C065bcf1cC533E25CE11b2` | 1 | 0.019979 | 0 | 2 | 0.01995002 | 0 |

### Sponsor Vaults
| Sponsor | Address | Initial Locked (PROS) | Final Locked (PROS) | Vault Max Gas | Pending Withdraw | Health |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| ChallengeSponsor | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` | 409.999246511 | 409.999143746 | 20 gwei | 0 | HEALTHY |
| TargetedSponsor | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` | 999.99996395 | 999.99996395 | 20 gwei | 0 | HEALTHY |
| FaucetSponsor | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` | 999.982159716 | 999.982159716 | 20 gwei | 0 | HEALTHY |

## 2. Boundary Verification Results & Fee Attribution

| Case | Result | Preflight | Classification | Fee Bearer | Total Fee (PROS) | Explorer Link |
| :--- | :---: | :---: | :--- | :--- | ---: | :--- |
| **A1_IDENTITY_SPOOF** | PASS | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | 0.00002898 | [`0xc71187b03b...`](https://atlantic.pharosscan.xyz/tx/0xc71187b03b433d22ec43976e0a4e4447ffd06244a336657c56fdff64e0969200) |
| **A2_CALL_ISOLATION** | PASS | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | 0.000027399 | [`0x79086b6917...`](https://atlantic.pharosscan.xyz/tx/0x79086b6917efbd86919a3aa0f2e40aa871932fdecb86dc74b6a8b9be036ab1c9) |
| **B1_SPONSORED_SUCCESS** | PASS | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` | 0.000034266 | [`0xb388f8a308...`](https://atlantic.pharosscan.xyz/tx/0xb388f8a308d7e59724017570588f2a45cf381e053c555be3b18751e08f43464a) |
| **B2_APP_REVERT_ATTRIBUTION** | PASS | `BLOCK` | `SPONSORED_APP_REVERT` | `SPONSOR_VAULT` | 0.000034233 | [`0xe40e8409e4...`](https://atlantic.pharosscan.xyz/tx/0xe40e8409e4cbecee879d904a4113deda0054727cb7e7e1c41f04a82ca4ec6a1f) |
| **B3_SELF_PAID_DIRECT_WILLPAY** | PASS | `ALLOW` | `SELF_PAID_DIRECT` | `SENDER_ORDINARY_BALANCE` | 0.000030319 | [`0x2ee7a84c13...`](https://atlantic.pharosscan.xyz/tx/0x2ee7a84c13bdf6f0194e939a82853aab23fde249a03563639caab88eebfe0ffd) |
| **B4_ACCOUNT_B_CONTROL** | PASS | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` | 0.000034266 | [`0xdd52d5e49e...`](https://atlantic.pharosscan.xyz/tx/0xdd52d5e49eb360598f3f8c99d56d4cfee24d66d1920f73f63217d907ef5a8a28) |

## 3. Detailed Fee-Attribution & Settlement Notes

### Case A1: Account C spoofing Account A via payerData (`PASS`)
- **Tx Hash:** [`0xc71187b03b433d22ec43976e0a4e4447ffd06244a336657c56fdff64e0969200`](https://atlantic.pharosscan.xyz/tx/0xc71187b03b433d22ec43976e0a4e4447ffd06244a336657c56fdff64e0969200)
- **Block / Index:** `#34266150` / `0`
- **Gas Used / Effective Price:** `28980` @ `1 gwei`
- **Fee Split:** baseFee=`0.00002898 PROS`, priorityFee=`0 PROS`
- **Sender Ordinary Delta:** `-0.00002898 PROS`
- **Payer Vault Delta (block-level):** `0 PROS`
- **ChallengeSponsor Quota Delta:** `0` -> `0 PROS`
- Preflight verdict: BLOCK.
- [FAIL] Contract Payer willPay(PaymentContext): Sponsor contract explicitly returned false [policy checkPayment=InsufficientBudget, reserve=0.00033 PROS, remaining=0 PROS]
- Type 0x53 tx declined by sponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B at execution (status=0): per Atlantic v0.19.0 rules, tx is still included and SENDER 0xEfE928df91bd730b25C065bcf1cC533E25CE11b2 paid 0.00002898 PROS (28980 gas @ 1 gwei).
- ChallengeSponsor remainingBudgetWei remained unchanged at 0 PROS (no QuotaReserved log emitted).
- Sender ordinary balance delta (-0.00002898 PROS) confirms sender bore the declined tx fee.
- Account A remainingBudgetWei untouched: 0.02 -> 0.02 PROS.

### Case A2: Account A tampering with nonzero native value (value = 1 wei) (`PASS`)
- **Tx Hash:** [`0x79086b6917efbd86919a3aa0f2e40aa871932fdecb86dc74b6a8b9be036ab1c9`](https://atlantic.pharosscan.xyz/tx/0x79086b6917efbd86919a3aa0f2e40aa871932fdecb86dc74b6a8b9be036ab1c9)
- **Block / Index:** `#34266163` / `0`
- **Gas Used / Effective Price:** `27399` @ `1 gwei`
- **Fee Split:** baseFee=`0.000027399 PROS`, priorityFee=`0 PROS`
- **Sender Ordinary Delta:** `-0.000027399 PROS`
- **Payer Vault Delta (block-level):** `0 PROS`
- **ChallengeSponsor Quota Delta:** `0.02` -> `0.02 PROS`
- Preflight verdict: BLOCK.
- [FAIL] Contract Payer willPay(PaymentContext): Sponsor contract explicitly returned false [policy checkPayment=NonZeroValue, reserve=0 PROS, remaining=0.02 PROS]
- [FAIL] Target Body Execution Simulation (Revert-Drain Guard): REVERT-DRAIN RISK: Target call reverts (Execution reverted for an unknown reason.). On Pharos 0x53, an included app-level revert STILL consumes sponsor quota and charges gas to the payer!
- Type 0x53 tx declined by sponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B at execution (status=0): per Atlantic v0.19.0 rules, tx is still included and SENDER 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf paid 0.000027399 PROS (27399 gas @ 1 gwei).
- ChallengeSponsor remainingBudgetWei remained unchanged at 0.02 PROS (no QuotaReserved log emitted).
- Sender ordinary balance delta (-0.000027399 PROS) confirms sender bore the declined tx fee.
- Account A remainingBudgetWei untouched: 0.02 -> 0.02 PROS.

### Case B1: Account A valid sponsored 0x53 transaction (ReferenceApp.run(1)) (`PASS`)
- **Tx Hash:** [`0xb388f8a308d7e59724017570588f2a45cf381e053c555be3b18751e08f43464a`](https://atlantic.pharosscan.xyz/tx/0xb388f8a308d7e59724017570588f2a45cf381e053c555be3b18751e08f43464a)
- **Block / Index:** `#34266177` / `0`
- **Gas Used / Effective Price:** `34266` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034266 PROS`, priorityFee=`0 PROS`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034266 PROS`
- **ChallengeSponsor Quota Delta:** `0.02` -> `0.01967 PROS`
- Preflight verdict: ALLOW.
- Type 0x53 sponsored tx: gas (0.000034266 PROS = 34266 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- ChallengeSponsor remainingBudgetWei: 0.02 -> 0.01967 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034266 PROS) matches tx fee wei-for-wei.

### Case B2: Account A intentional app-level revert (ReferenceApp.run(0) — sponsor charged & quota consumed) (`PASS`)
- **Tx Hash:** [`0xe40e8409e4cbecee879d904a4113deda0054727cb7e7e1c41f04a82ca4ec6a1f`](https://atlantic.pharosscan.xyz/tx/0xe40e8409e4cbecee879d904a4113deda0054727cb7e7e1c41f04a82ca4ec6a1f)
- **Block / Index:** `#34266191` / `0`
- **Gas Used / Effective Price:** `34233` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034233 PROS`, priorityFee=`0 PROS`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034233 PROS`
- **ChallengeSponsor Quota Delta:** `0.01967` -> `0.01934 PROS`
- Preflight Revert-Drain Guard detected revert: true (willPay still approved: true).
- Type 0x53 sponsored tx: gas (0.000034233 PROS = 34233 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- Application-level revert (status=0): per Pharos 0x53 rules, sponsor STILL pays gas and quota is STILL consumed; body value transfer is reverted.
- ChallengeSponsor remainingBudgetWei: 0.01967 -> 0.01934 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034233 PROS) matches tx fee wei-for-wei.

### Case B3: Account A self-paid direct EIP-1559 call to ChallengeSponsor.willPay (`PASS`)
- **Tx Hash:** [`0x2ee7a84c13bdf6f0194e939a82853aab23fde249a03563639caab88eebfe0ffd`](https://atlantic.pharosscan.xyz/tx/0x2ee7a84c13bdf6f0194e939a82853aab23fde249a03563639caab88eebfe0ffd)
- **Block / Index:** `#34266201` / `0`
- **Gas Used / Effective Price:** `30319` @ `1 gwei`
- **Fee Split:** baseFee=`0.000030319 PROS`, priorityFee=`0 PROS`
- **Sender Ordinary Delta:** `-0.000030319 PROS`
- **Payer Vault Delta (block-level):** `n/a PROS`
- Non-sponsored tx (type=0x2): sender 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf paid 0.000030319 PROS gas directly from ordinary balance.
- Sender ordinary balance delta (-0.000030319 PROS) matches -(fee + value) wei-for-wei.

### Case B4: Account B clean control sponsored 0x53 transaction (ReferenceApp.run(1)) (`PASS`)
- **Tx Hash:** [`0xdd52d5e49eb360598f3f8c99d56d4cfee24d66d1920f73f63217d907ef5a8a28`](https://atlantic.pharosscan.xyz/tx/0xdd52d5e49eb360598f3f8c99d56d4cfee24d66d1920f73f63217d907ef5a8a28)
- **Block / Index:** `#34266214` / `1`
- **Gas Used / Effective Price:** `34266` @ `1 gwei`
- **Fee Split:** baseFee=`0.000034266 PROS`, priorityFee=`0 PROS`
- **Sender Ordinary Delta:** `0 PROS`
- **Payer Vault Delta (block-level):** `-0.000034266 PROS`
- **ChallengeSponsor Quota Delta:** `0.01` -> `0.00967 PROS`
- Preflight verdict: ALLOW.
- Type 0x53 sponsored tx: gas (0.000034266 PROS = 34266 gas @ 1 gwei) attributed to payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B SponsorRegistry vault.
- Decoded QuotaReserved event from payer: reserved 0.00033 PROS upfront from sender's policy budget.
- ChallengeSponsor remainingBudgetWei: 0.01 -> 0.00967 PROS (delta=-0.00033 PROS).
- Sender ordinary balance delta (0 PROS) matches expected 0 PROS — confirms sender paid 0 gas.
- SponsorRegistry vault debit (0.000034266 PROS) matches tx fee wei-for-wei.
