# Historical Evidence Verification — `pharos-sponsor-guard`

- **Mode:** `READ_ONLY` — read-only chain queries. No keys, no transactions broadcast, no quota consumed.
- **Verified at:** 2026-12-13T13:22:44.921Z (verification time — distinct from the historical transaction timestamps below)
- **Verifier:** v1.1.10 · **Evidence producer:** v1.1.0 (`8335bf3fcc800bee802396c7a9c4c5b7b8acef6f`, generated 2026-12-10T11:39:35.409Z)
- **Network:** Pharos Atlantic Testnet — expected chain id 688689, observed 688689
- **Manifest SHA-256 (LF-normalized):** `ee0349dc99d5295d115df442e5c854b3f8e860e1bb7155f7c89d9a4ade647248`
- **Overall:** `PASS` · exit code 0

## 1. Transactions

| Case | Status | Block | Operation | Classification | Actual gas fee | Fee bearer | Confidence | Trace |
| :--- | :--- | ---: | :--- | :--- | ---: | :--- | :--- | :--- |
| **A1** Identity Isolation · [`0x71fc5de1ac…`](https://atlantic.pharosscan.xyz/tx/0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919) | PASS | 34314836 | `ReferenceApp.run(1)` | SPONSOR_DECLINED_SENDER_PAID | 0.00002898 PROS | SENDER_ORDINARY_BALANCE | CORROBORATED | UNAVAILABLE |
| **A2** Value Tamper (Call Isolation) · [`0x78fc0fd467…`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c) | PASS | 34314854 | `ReferenceApp.run(1)` | SPONSOR_DECLINED_SENDER_PAID | 0.000027399 PROS | SENDER_ORDINARY_BALANCE | CORROBORATED | UNAVAILABLE |
| **B1** Sponsored Success · [`0x4300d6c996…`](https://atlantic.pharosscan.xyz/tx/0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755) | PASS | 34314872 | `ReferenceApp.run(1)` | SPONSORED_SUCCESS | 0.000034266 PROS | SPONSOR_VAULT | CONFIRMED | NOT_APPLICABLE |
| **B2** Sponsored App Revert · [`0xbd4cdb734e…`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc) | PASS | 34314883 | `ReferenceApp.run(0)` | SPONSORED_APP_REVERT | 0.000034233 PROS | SPONSOR_VAULT | CONFIRMED | UNAVAILABLE |
| **B3** Direct Sender Payment · [`0xf7f9427633…`](https://atlantic.pharosscan.xyz/tx/0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04) | PASS | 34314897 | `ChallengeSponsor.willPay(sender=0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf)` | SELF_PAID_DIRECT | 0.000030319 PROS | SENDER_ORDINARY_BALANCE | CONFIRMED | NOT_APPLICABLE |
| **B4** Account B Control · [`0x47e53cba8c…`](https://atlantic.pharosscan.xyz/tx/0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987) | PASS | 34314907 | `ReferenceApp.run(1)` | SPONSORED_SUCCESS | 0.000034266 PROS | SPONSOR_VAULT | CONFIRMED | NOT_APPLICABLE |

## 2. Boundaries and control

| Group | Cases | Status |
| :--- | :--- | :--- |
| Boundary 1 — Identity & Call Isolation | A1_IDENTITY_SPOOF, A2_CALL_ISOLATION | PASS |
| Boundary 2 — Revert-Drain Attribution | B2_APP_REVERT_ATTRIBUTION, B3_SELF_PAID_DIRECT_WILLPAY | PASS |
| Account B Control (not a boundary) | B4_ACCOUNT_B_CONTROL | PASS |

## 3. Assertions

### A1 Identity Isolation — `PASS`

| Assertion | Mandatory | Status | Expected (wei unless stated) | Observed | Note |
| :--- | :---: | :--- | ---: | ---: | :--- |
| transaction_found — Transaction and receipt are known to the queried node | yes | PASS | — | unavailable |  |
| call_operation — Decoded application operation (calldata) | yes | PASS | ReferenceApp.run(1) | ReferenceApp.run(1) |  |
| spoofed_payer_data — Spoofed payerData encodes Account A (0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf) | yes | PASS | 0x0000000000000000000000006b176265ad5e7c71e1f5ca777aecdf1402d8a8bf | 0x0000000000000000000000006b176265ad5e7c71e1f5ca777aecdf1402d8a8bf |  |
| tx_hash — Transaction hash | yes | PASS | 0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919 | 0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919 |  |
| tx_type — Transaction type | yes | PASS | 0x53 | 0x53 |  |
| sender — Sender | yes | PASS | 0xefe928df91bd730b25c065bcf1cc533e25ce11b2 | 0xefe928df91bd730b25c065bcf1cc533e25ce11b2 |  |
| target — Target contract | yes | PASS | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 |  |
| block_number — Inclusion block | yes | PASS | 34314836 | 34314836 |  |
| execution_status — Execution status | yes | PASS | reverted | reverted |  |
| value_wei — Value transferred (wei) | yes | PASS | 0 | 0 |  |
| gas_used — Gas used | yes | PASS | 28980 | 28980 |  |
| effective_gas_price_wei — Effective gas price (wei) | yes | PASS | 1000000000 | 1000000000 |  |
| fee_wei — Actual gas expenditure = gasUsed × effectiveGasPrice (wei) | yes | PASS | 28980000000000 | 28980000000000 |  |
| classification — Fee classification (current attribution engine) | yes | PASS | SPONSOR_DECLINED_SENDER_PAID | SPONSOR_DECLINED_SENDER_PAID |  |
| fee_bearer — Fee bearer | yes | PASS | SENDER_ORDINARY_BALANCE | SENDER_ORDINARY_BALANCE |  |
| transaction_index — Transaction index in block | no | PASS | 1 | 1 |  |
| sponsor — Sponsor (payer) | yes | PASS | 0xfa219f1493d5ee63cebc266327e40f0a299d431b | 0xfa219f1493d5ee63cebc266327e40f0a299d431b |  |
| sponsor_decline — Sponsor declined at execution (no approval evidence for this transaction) | yes | PASS | — | unavailable |  |
| no_quota_reserved — No QuotaReserved log in this receipt | yes | PASS | none | none |  |
| quota_before_wei — Policy quota at N−1 (wei) | yes | PASS | 0 | 0 |  |
| quota_after_wei — Policy quota at N (wei) | yes | PASS | 0 | 0 |  |
| sender_balance_delta_wei — Sender ordinary balance delta N−1 → N (wei) | yes | PASS | -28980000000000 | -28980000000000 |  |
| vault_delta_wei — Sponsor vault locked-balance delta N−1 → N (wei; block-level aggregate) | no | PASS | 0 | 0 |  |
| trace_availability — Execution-time sponsor trace: UNAVAILABLE | no | NOT_EXECUTED | — | unavailable | HTTP 403 · code -32012 · Method "debug_traceTransaction" is not available on this public endpoint. Not a sponsor decision; other evidence is used instead. |
| evidence_confidence — Evidence confidence: CORROBORATED | no | PASS | — | unavailable |  |
| identity_quota_unchanged — Budget of the spoofed identity (Account A) unchanged by this transaction (wei) | yes | PASS | 0 | 0 |  |

### A2 Value Tamper (Call Isolation) — `PASS`

| Assertion | Mandatory | Status | Expected (wei unless stated) | Observed | Note |
| :--- | :---: | :--- | ---: | ---: | :--- |
| transaction_found — Transaction and receipt are known to the queried node | yes | PASS | — | unavailable |  |
| call_operation — Decoded application operation (calldata) | yes | PASS | ReferenceApp.run(1) | ReferenceApp.run(1) |  |
| tx_hash — Transaction hash | yes | PASS | 0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c | 0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c |  |
| tx_type — Transaction type | yes | PASS | 0x53 | 0x53 |  |
| sender — Sender | yes | PASS | 0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf | 0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf |  |
| target — Target contract | yes | PASS | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 |  |
| block_number — Inclusion block | yes | PASS | 34314854 | 34314854 |  |
| execution_status — Execution status | yes | PASS | reverted | reverted |  |
| value_wei — Value transferred (wei) | yes | PASS | 1 | 1 |  |
| gas_used — Gas used | yes | PASS | 27399 | 27399 |  |
| effective_gas_price_wei — Effective gas price (wei) | yes | PASS | 1000000000 | 1000000000 |  |
| fee_wei — Actual gas expenditure = gasUsed × effectiveGasPrice (wei) | yes | PASS | 27399000000000 | 27399000000000 |  |
| classification — Fee classification (current attribution engine) | yes | PASS | SPONSOR_DECLINED_SENDER_PAID | SPONSOR_DECLINED_SENDER_PAID |  |
| fee_bearer — Fee bearer | yes | PASS | SENDER_ORDINARY_BALANCE | SENDER_ORDINARY_BALANCE |  |
| transaction_index — Transaction index in block | no | PASS | 0 | 0 |  |
| sponsor — Sponsor (payer) | yes | PASS | 0xfa219f1493d5ee63cebc266327e40f0a299d431b | 0xfa219f1493d5ee63cebc266327e40f0a299d431b |  |
| sponsor_decline — Sponsor declined at execution (no approval evidence for this transaction) | yes | PASS | — | unavailable |  |
| no_quota_reserved — No QuotaReserved log in this receipt | yes | PASS | none | none |  |
| quota_before_wei — Policy quota at N−1 (wei) | yes | PASS | 18680000000000000 | 18680000000000000 |  |
| quota_after_wei — Policy quota at N (wei) | yes | PASS | 18680000000000000 | 18680000000000000 |  |
| sender_balance_delta_wei — Sender ordinary balance delta N−1 → N (wei) | yes | PASS | -27399000000000 | -27399000000000 |  |
| vault_delta_wei — Sponsor vault locked-balance delta N−1 → N (wei; block-level aggregate) | no | PASS | 0 | 0 |  |
| trace_availability — Execution-time sponsor trace: UNAVAILABLE | no | NOT_EXECUTED | — | unavailable | HTTP 403 · code -32012 · Method "debug_traceTransaction" is not available on this public endpoint. Not a sponsor decision; other evidence is used instead. |
| evidence_confidence — Evidence confidence: CORROBORATED | no | PASS | — | unavailable |  |

### B1 Sponsored Success — `PASS`

| Assertion | Mandatory | Status | Expected (wei unless stated) | Observed | Note |
| :--- | :---: | :--- | ---: | ---: | :--- |
| transaction_found — Transaction and receipt are known to the queried node | yes | PASS | — | unavailable |  |
| call_operation — Decoded application operation (calldata) | yes | PASS | ReferenceApp.run(1) | ReferenceApp.run(1) |  |
| tx_hash — Transaction hash | yes | PASS | 0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755 | 0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755 |  |
| tx_type — Transaction type | yes | PASS | 0x53 | 0x53 |  |
| sender — Sender | yes | PASS | 0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf | 0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf |  |
| target — Target contract | yes | PASS | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 |  |
| block_number — Inclusion block | yes | PASS | 34314872 | 34314872 |  |
| execution_status — Execution status | yes | PASS | success | success |  |
| value_wei — Value transferred (wei) | yes | PASS | 0 | 0 |  |
| gas_used — Gas used | yes | PASS | 34266 | 34266 |  |
| effective_gas_price_wei — Effective gas price (wei) | yes | PASS | 1000000000 | 1000000000 |  |
| fee_wei — Actual gas expenditure = gasUsed × effectiveGasPrice (wei) | yes | PASS | 34266000000000 | 34266000000000 |  |
| classification — Fee classification (current attribution engine) | yes | PASS | SPONSORED_SUCCESS | SPONSORED_SUCCESS |  |
| fee_bearer — Fee bearer | yes | PASS | SPONSOR_VAULT | SPONSOR_VAULT |  |
| transaction_index — Transaction index in block | no | PASS | 0 | 0 |  |
| sponsor — Sponsor (payer) | yes | PASS | 0xfa219f1493d5ee63cebc266327e40f0a299d431b | 0xfa219f1493d5ee63cebc266327e40f0a299d431b |  |
| sponsor_approval — Positive sponsor approval evidence (QuotaReserved log in this receipt) | yes | PASS | — | unavailable |  |
| quota_reserved_log_wei — Reservation decoded from the QuotaReserved log (wei) | yes | PASS | 330000000000000 | 330000000000000 |  |
| quota_reservation_wei — Policy quota consumed at N−1 → N (exact amount) | yes | PASS | 330000000000000 | 330000000000000 |  |
| reservation_formula_wei — Reservation equals gasLimit × maxFeePerGas (wei) | no | PASS | 330000000000000 | 330000000000000 | 150000 gas × 2200000000 wei |
| quota_before_wei — Policy quota at N−1 (wei) | yes | PASS | 18680000000000000 | 18680000000000000 |  |
| quota_after_wei — Policy quota at N (wei) | yes | PASS | 18350000000000000 | 18350000000000000 |  |
| sender_balance_delta_wei — Sender ordinary balance delta N−1 → N (wei) | yes | PASS | 0 | 0 |  |
| vault_delta_wei — Sponsor vault locked-balance delta N−1 → N (wei; block-level aggregate) | no | PASS | -34266000000000 | -34266000000000 |  |
| evidence_confidence — Evidence confidence: CONFIRMED | no | PASS | — | unavailable |  |

### B2 Sponsored App Revert — `PASS`

| Assertion | Mandatory | Status | Expected (wei unless stated) | Observed | Note |
| :--- | :---: | :--- | ---: | ---: | :--- |
| transaction_found — Transaction and receipt are known to the queried node | yes | PASS | — | unavailable |  |
| call_operation — Decoded application operation (calldata) | yes | PASS | ReferenceApp.run(0) | ReferenceApp.run(0) |  |
| tx_hash — Transaction hash | yes | PASS | 0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc | 0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc |  |
| tx_type — Transaction type | yes | PASS | 0x53 | 0x53 |  |
| sender — Sender | yes | PASS | 0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf | 0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf |  |
| target — Target contract | yes | PASS | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 |  |
| block_number — Inclusion block | yes | PASS | 34314883 | 34314883 |  |
| execution_status — Execution status | yes | PASS | reverted | reverted |  |
| value_wei — Value transferred (wei) | yes | PASS | 0 | 0 |  |
| gas_used — Gas used | yes | PASS | 34233 | 34233 |  |
| effective_gas_price_wei — Effective gas price (wei) | yes | PASS | 1000000000 | 1000000000 |  |
| fee_wei — Actual gas expenditure = gasUsed × effectiveGasPrice (wei) | yes | PASS | 34233000000000 | 34233000000000 |  |
| classification — Fee classification (current attribution engine) | yes | PASS | SPONSORED_APP_REVERT | SPONSORED_APP_REVERT |  |
| fee_bearer — Fee bearer | yes | PASS | SPONSOR_VAULT | SPONSOR_VAULT |  |
| transaction_index — Transaction index in block | no | PASS | 0 | 0 |  |
| sponsor — Sponsor (payer) | yes | PASS | 0xfa219f1493d5ee63cebc266327e40f0a299d431b | 0xfa219f1493d5ee63cebc266327e40f0a299d431b |  |
| sponsor_approval — Positive sponsor approval evidence (QuotaReserved log in this receipt) | yes | PASS | — | unavailable |  |
| quota_reserved_log_wei — Reservation decoded from the QuotaReserved log (wei) | yes | PASS | 330000000000000 | 330000000000000 |  |
| quota_reservation_wei — Policy quota consumed at N−1 → N (exact amount) | yes | PASS | 330000000000000 | 330000000000000 |  |
| reservation_formula_wei — Reservation equals gasLimit × maxFeePerGas (wei) | no | PASS | 330000000000000 | 330000000000000 | 150000 gas × 2200000000 wei |
| quota_before_wei — Policy quota at N−1 (wei) | yes | PASS | 18350000000000000 | 18350000000000000 |  |
| quota_after_wei — Policy quota at N (wei) | yes | PASS | 18020000000000000 | 18020000000000000 |  |
| sender_balance_delta_wei — Sender ordinary balance delta N−1 → N (wei) | yes | PASS | 0 | 0 |  |
| vault_delta_wei — Sponsor vault locked-balance delta N−1 → N (wei; block-level aggregate) | no | PASS | -34233000000000 | -34233000000000 |  |
| trace_availability — Execution-time sponsor trace: UNAVAILABLE | no | NOT_EXECUTED | — | unavailable | HTTP 403 · code -32012 · Method "debug_traceTransaction" is not available on this public endpoint. Not a sponsor decision; other evidence is used instead. |
| evidence_confidence — Evidence confidence: CONFIRMED | no | PASS | — | unavailable |  |

### B3 Direct Sender Payment — `PASS`

| Assertion | Mandatory | Status | Expected (wei unless stated) | Observed | Note |
| :--- | :---: | :--- | ---: | ---: | :--- |
| transaction_found — Transaction and receipt are known to the queried node | yes | PASS | — | unavailable |  |
| call_operation — Decoded application operation (calldata) | yes | PASS | ChallengeSponsor.willPay(sender=0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf) | ChallengeSponsor.willPay(sender=0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf) |  |
| tx_hash — Transaction hash | yes | PASS | 0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04 | 0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04 |  |
| tx_type — Transaction type | yes | PASS | 0x2 | 0x2 |  |
| sender — Sender | yes | PASS | 0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf | 0x6b176265ad5e7c71e1f5ca777aecdf1402d8a8bf |  |
| target — Target contract | yes | PASS | 0xfa219f1493d5ee63cebc266327e40f0a299d431b | 0xfa219f1493d5ee63cebc266327e40f0a299d431b |  |
| block_number — Inclusion block | yes | PASS | 34314897 | 34314897 |  |
| execution_status — Execution status | yes | PASS | success | success |  |
| value_wei — Value transferred (wei) | yes | PASS | 0 | 0 |  |
| gas_used — Gas used | yes | PASS | 30319 | 30319 |  |
| effective_gas_price_wei — Effective gas price (wei) | yes | PASS | 1000000000 | 1000000000 |  |
| fee_wei — Actual gas expenditure = gasUsed × effectiveGasPrice (wei) | yes | PASS | 30319000000000 | 30319000000000 |  |
| classification — Fee classification (current attribution engine) | yes | PASS | SELF_PAID_DIRECT | SELF_PAID_DIRECT |  |
| fee_bearer — Fee bearer | yes | PASS | SENDER_ORDINARY_BALANCE | SENDER_ORDINARY_BALANCE |  |
| transaction_index — Transaction index in block | no | PASS | 0 | 0 |  |
| sender_balance_delta_wei — Sender ordinary balance delta N−1 → N (wei) | yes | PASS | -30319000000000 | -30319000000000 |  |
| evidence_confidence — Evidence confidence: CONFIRMED | no | PASS | — | unavailable |  |

### B4 Account B Control — `PASS`

| Assertion | Mandatory | Status | Expected (wei unless stated) | Observed | Note |
| :--- | :---: | :--- | ---: | ---: | :--- |
| transaction_found — Transaction and receipt are known to the queried node | yes | PASS | — | unavailable |  |
| call_operation — Decoded application operation (calldata) | yes | PASS | ReferenceApp.run(1) | ReferenceApp.run(1) |  |
| tx_hash — Transaction hash | yes | PASS | 0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987 | 0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987 |  |
| tx_type — Transaction type | yes | PASS | 0x53 | 0x53 |  |
| sender — Sender | yes | PASS | 0x795f5bb699f7248d5adb818b152543be7ecceb2b | 0x795f5bb699f7248d5adb818b152543be7ecceb2b |  |
| target — Target contract | yes | PASS | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 | 0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983 |  |
| block_number — Inclusion block | yes | PASS | 34314907 | 34314907 |  |
| execution_status — Execution status | yes | PASS | success | success |  |
| value_wei — Value transferred (wei) | yes | PASS | 0 | 0 |  |
| gas_used — Gas used | yes | PASS | 34266 | 34266 |  |
| effective_gas_price_wei — Effective gas price (wei) | yes | PASS | 1000000000 | 1000000000 |  |
| fee_wei — Actual gas expenditure = gasUsed × effectiveGasPrice (wei) | yes | PASS | 34266000000000 | 34266000000000 |  |
| classification — Fee classification (current attribution engine) | yes | PASS | SPONSORED_SUCCESS | SPONSORED_SUCCESS |  |
| fee_bearer — Fee bearer | yes | PASS | SPONSOR_VAULT | SPONSOR_VAULT |  |
| transaction_index — Transaction index in block | no | PASS | 0 | 0 |  |
| sponsor — Sponsor (payer) | yes | PASS | 0xfa219f1493d5ee63cebc266327e40f0a299d431b | 0xfa219f1493d5ee63cebc266327e40f0a299d431b |  |
| sponsor_approval — Positive sponsor approval evidence (QuotaReserved log in this receipt) | yes | PASS | — | unavailable |  |
| quota_reserved_log_wei — Reservation decoded from the QuotaReserved log (wei) | yes | PASS | 330000000000000 | 330000000000000 |  |
| quota_reservation_wei — Policy quota consumed at N−1 → N (exact amount) | yes | PASS | 330000000000000 | 330000000000000 |  |
| reservation_formula_wei — Reservation equals gasLimit × maxFeePerGas (wei) | no | PASS | 330000000000000 | 330000000000000 | 150000 gas × 2200000000 wei |
| quota_before_wei — Policy quota at N−1 (wei) | yes | PASS | 9340000000000000 | 9340000000000000 |  |
| quota_after_wei — Policy quota at N (wei) | yes | PASS | 9010000000000000 | 9010000000000000 |  |
| sender_balance_delta_wei — Sender ordinary balance delta N−1 → N (wei) | yes | PASS | 0 | 0 |  |
| vault_delta_wei — Sponsor vault locked-balance delta N−1 → N (wei; block-level aggregate) | no | PASS | -34266000000000 | -34266000000000 |  |
| evidence_confidence — Evidence confidence: CONFIRMED | no | PASS | — | unavailable |  |

### Evidence file integrity and network

| Assertion | Mandatory | Status | Expected (wei unless stated) | Observed | Note |
| :--- | :---: | :--- | ---: | ---: | :--- |
| chain_id — Network chain id | yes | PASS | 688689 | 688689 |  |
| checksum:SUBMISSION_PROOF.md — Checksum of SUBMISSION_PROOF.md (SHA-256, LF-normalized) | yes | PASS | 3c5c9f6d39d8a46b64aecbc9b8597b0e0e495cf5c7d0d70d5a94a4799920f620 | 3c5c9f6d39d8a46b64aecbc9b8597b0e0e495cf5c7d0d70d5a94a4799920f620 |  |
| checksum:reports/verification-report.json — Checksum of reports/verification-report.json (SHA-256, LF-normalized) | yes | PASS | 2d20ee100b7fb5c4a9db95524a6dcf7e71bd0506bf3422d9676fe0c9df3f8d90 | 2d20ee100b7fb5c4a9db95524a6dcf7e71bd0506bf3422d9676fe0c9df3f8d90 |  |
| checksum:reports/verification-report.md — Checksum of reports/verification-report.md (SHA-256, LF-normalized) | yes | PASS | 4d54da5752048a9636f1cf1b1c441fc3585334b69ea01222a600b22c1d668007 | 4d54da5752048a9636f1cf1b1c441fc3585334b69ea01222a600b22c1d668007 |  |
| checksum:evidence/historical-manifest.json — Checksum of evidence/historical-manifest.json (SHA-256, LF-normalized) | yes | PASS | ee0349dc99d5295d115df442e5c854b3f8e860e1bb7155f7c89d9a4ade647248 | ee0349dc99d5295d115df442e5c854b3f8e860e1bb7155f7c89d9a4ade647248 |  |
| checksum:evidence/chain-evidence.json — Checksum of evidence/chain-evidence.json (SHA-256, LF-normalized) | yes | PASS | e4b711fe7ea795f2a43572a51a43fb3e6f8e861e1f8860a602ed442a39eee0f5 | e4b711fe7ea795f2a43572a51a43fb3e6f8e861e1f8860a602ed442a39eee0f5 |  |

## 4. Block ranges — why the v1.1.0 report shows two ranges

The v1.1.0 report states its window as one range, while its final account snapshots carry later block numbers. Both are correct: they are different observations, shown here from the recorded block identities.

| Observation | Blocks | Covers |
| :--- | :--- | :--- |
| Report window (as stated) | #34314822 → #34314911 | First pool snapshot → final pool snapshot |
| Transaction execution | #34314836 → #34314907 | The six transactions, each in its own block |
| Account snapshots, initial | #34314826 → #34314827 | Nonce, balance and budget of A, B and C before the run |
| Account snapshots, final | #34314914, #34314915, #34314916 | The same accounts after the run |
| Everything together | #34314822 → #34314916 | Complete span of the recorded evidence |

The final pool snapshot was read at #34314911 (timestamp 1796902770). The final account snapshots were taken afterwards as separate unpinned `latest` reads and landed on #34314914 (timestamp 1796902772), #34314915 (timestamp 1796902773), #34314916 (timestamp 1796902774). In this report every observation is pinned to an explicit block number and hash.

## 5. Availability of evidence

- Receipts: 6/6 available
- Sender balance N−1→N: 6/6 · policy quota: 5/5 · sponsor vault: 5/5 · account snapshots: 6/6
- Execution-time trace: 3 UNAVAILABLE, 3 NOT_APPLICABLE — HTTP 403 · code -32012 · Method "debug_traceTransaction" is not available on this public endpoint. Not a sponsor decision; other evidence is used instead.

## 6. Financial reconciliation (exact wei)

### Per transaction

| Case | Actual gas fee (wei) | Paid by | Policy quota consumed N−1→N (wei) |
| :--- | ---: | :--- | ---: |
| A1_IDENTITY_SPOOF | 28980000000000 | SENDER_ORDINARY_BALANCE | 0 |
| A2_CALL_ISOLATION | 27399000000000 | SENDER_ORDINARY_BALANCE | 0 |
| B1_SPONSORED_SUCCESS | 34266000000000 | SPONSOR_VAULT | 330000000000000 |
| B2_APP_REVERT_ATTRIBUTION | 34233000000000 | SPONSOR_VAULT | 330000000000000 |
| B3_SELF_PAID_DIRECT_WILLPAY | 30319000000000 | SENDER_ORDINARY_BALANCE | NOT_APPLICABLE |
| B4_ACCOUNT_B_CONTROL | 34266000000000 | SPONSOR_VAULT | 330000000000000 |

### Totals over the six recorded transactions

| Measure | Re-derived (wei) |
| :--- | ---: |
| gasExpenditureWei | 189463000000000 |
| sponsorPaidWei | 102765000000000 |
| senderPaidWei | 86698000000000 |
| unresolvedFeeWei | 0 |
| attributionComplete | true |
| quotaConsumedWei | 990000000000000 |

### Policy quota reserved versus actual gas expenditure

| Case | Observed reservation (wei) | Expected reservation (wei) | Actual gas fee (wei) | Observed reserved ÷ fee |
| :--- | ---: | ---: | ---: | ---: |
| B1_SPONSORED_SUCCESS | 330000000000000 (150000 × 2200000000) | 330000000000000 | 34266000000000 | 9.6305 |
| B2_APP_REVERT_ATTRIBUTION | 330000000000000 (150000 × 2200000000) | 330000000000000 | 34233000000000 | 9.6398 |
| B4_ACCOUNT_B_CONTROL | 330000000000000 (150000 × 2200000000) | 330000000000000 | 34266000000000 | 9.6305 |

The reservation is what the sponsor policy holds back upfront (`gasLimit × maxFeePerGas`); the gas fee is what execution actually cost (`gasUsed × effectiveGasPrice`) and what the SponsorRegistry settles from the vault. The ratio is computed from observed reservation evidence only (unavailable when missing or fee is zero) and is a property of these specific transactions, not a protocol constant.

### Whole-window sponsor vault movement

- ChallengeSponsor vault movement across the report window: **205497000000000 wei**
- Fees of the sponsor-paid transactions recorded here: **102765000000000 wei**
- Residual: **102732000000000 wei** — `UNEXPLAINED`. Whole-window movement of a sponsor vault shared with other users, versus the fees of the sponsor-paid transactions recorded here. The residual is not attributed to this project or to anyone else: the evidence does not say which transactions caused it.

### Accounts across the window

| Account | Nonce delta (recorded txs) | Balance change (wei) | Gas fees of recorded txs (wei) | Reconciles | Budget change (wei) | Quota consumed (wei) | Reconciles |
| :--- | :---: | ---: | ---: | :---: | ---: | ---: | :---: |
| A — Account A (Experiments) | 4 (4) | 57718000000000 | 57718000000000 | PASS | 660000000000000 | 660000000000000 | PASS |
| B — Account B (Control) | 1 (1) | 0 | 0 | PASS | 330000000000000 | 330000000000000 | PASS |
| C — Account C (Zero-Quota) | 1 (1) | 28980000000000 | 28980000000000 | PASS | 0 | 0 | PASS |

### Window assertions

- `PASS` (mandatory) `account_A_balance_initial_wei` — Account A ordinary balance, initial snapshot (wei): expected 19863564000000000, observed 19863564000000000
- `PASS` (mandatory) `account_A_budget_initial_wei` — Account A remainingBudgetWei, initial snapshot (wei): expected 18680000000000000, observed 18680000000000000
- `PASS` (mandatory) `account_A_balance_final_wei` — Account A ordinary balance, final snapshot (wei): expected 19805846000000000, observed 19805846000000000
- `PASS` (mandatory) `account_A_budget_final_wei` — Account A remainingBudgetWei, final snapshot (wei): expected 18020000000000000, observed 18020000000000000
- `PASS` (optional) `account_A_nonce_initial` — Account A nonce, initial snapshot: expected 9, observed 9
- `PASS` (optional) `account_A_nonce_final` — Account A nonce, final snapshot: expected 13, observed 13
- `PASS` (mandatory) `account_B_balance_initial_wei` — Account B ordinary balance, initial snapshot (wei): expected 19979000000000000, observed 19979000000000000
- `PASS` (mandatory) `account_B_budget_initial_wei` — Account B remainingBudgetWei, initial snapshot (wei): expected 9340000000000000, observed 9340000000000000
- `PASS` (mandatory) `account_B_balance_final_wei` — Account B ordinary balance, final snapshot (wei): expected 19979000000000000, observed 19979000000000000
- `PASS` (mandatory) `account_B_budget_final_wei` — Account B remainingBudgetWei, final snapshot (wei): expected 9010000000000000, observed 9010000000000000
- `PASS` (optional) `account_B_nonce_initial` — Account B nonce, initial snapshot: expected 3, observed 3
- `PASS` (optional) `account_B_nonce_final` — Account B nonce, final snapshot: expected 4, observed 4
- `PASS` (mandatory) `account_C_balance_initial_wei` — Account C ordinary balance, initial snapshot (wei): expected 19921040000000000, observed 19921040000000000
- `PASS` (mandatory) `account_C_budget_initial_wei` — Account C remainingBudgetWei, initial snapshot (wei): expected 0, observed 0
- `PASS` (mandatory) `account_C_balance_final_wei` — Account C ordinary balance, final snapshot (wei): expected 19892060000000000, observed 19892060000000000
- `PASS` (mandatory) `account_C_budget_final_wei` — Account C remainingBudgetWei, final snapshot (wei): expected 0, observed 0
- `PASS` (optional) `account_C_nonce_initial` — Account C nonce, initial snapshot: expected 3, observed 3
- `PASS` (optional) `account_C_nonce_final` — Account C nonce, final snapshot: expected 4, observed 4
- `PASS` (mandatory) `vault_initial_wei` — ChallengeSponsor vault locked balance at the initial pool snapshot (wei): expected 409997739335000000000, observed 409997739335000000000
- `PASS` (mandatory) `vault_final_wei` — ChallengeSponsor vault locked balance at the final pool snapshot (wei): expected 409997533838000000000, observed 409997533838000000000
- `PASS` (mandatory) `total_gas_expenditure_wei` — Total gas expenditure of the six recorded transactions (wei): expected 189463000000000, observed 189463000000000
- `PASS` (mandatory) `sponsor_paid_wei` — Gas paid by the sponsor vault (wei): expected 102765000000000, observed 102765000000000
- `PASS` (mandatory) `sender_paid_wei` — Gas paid by senders (wei): expected 86698000000000, observed 86698000000000
- `PASS` (mandatory) `unresolved_fee_wei` — Unresolved gas fees (wei): expected 0, observed 0
- `PASS` (mandatory) `quota_consumed_wei` — Policy quota consumed by the approved transactions (wei): expected 990000000000000, observed 990000000000000
- `PASS` (mandatory) `financial_totals_balance` — Total gas expenditure equals sponsor-paid + sender-paid + unresolved fees (wei): expected 189463000000000, observed 189463000000000
- `PASS` (optional) `account_A_balance_reconciles` — Account A: balance change across the window equals the gas fees of its recorded transactions: expected —, observed unavailable
- `PASS` (optional) `account_A_budget_reconciles` — Account A: budget change across the window equals the quota consumed by its recorded transactions: expected —, observed unavailable
- `PASS` (optional) `account_A_nonce_delta` — Account A: nonce delta equals its number of recorded transactions: expected 4, observed 4
- `PASS` (optional) `account_B_balance_reconciles` — Account B: balance change across the window equals the gas fees of its recorded transactions: expected —, observed unavailable
- `PASS` (optional) `account_B_budget_reconciles` — Account B: budget change across the window equals the quota consumed by its recorded transactions: expected —, observed unavailable
- `PASS` (optional) `account_B_nonce_delta` — Account B: nonce delta equals its number of recorded transactions: expected 1, observed 1
- `PASS` (optional) `account_C_balance_reconciles` — Account C: balance change across the window equals the gas fees of its recorded transactions: expected —, observed unavailable
- `PASS` (optional) `account_C_budget_reconciles` — Account C: budget change across the window equals the quota consumed by its recorded transactions: expected —, observed unavailable
- `PASS` (optional) `account_C_nonce_delta` — Account C: nonce delta equals its number of recorded transactions: expected 1, observed 1
- `PASS` (optional) `reservation_B1_SPONSORED_SUCCESS_formula` — B1_SPONSORED_SUCCESS: observed reservation equals gasLimit × maxFeePerGas: expected 330000000000000, observed 330000000000000
- `PASS` (optional) `reservation_B2_APP_REVERT_ATTRIBUTION_formula` — B2_APP_REVERT_ATTRIBUTION: observed reservation equals gasLimit × maxFeePerGas: expected 330000000000000, observed 330000000000000
- `PASS` (optional) `reservation_B4_ACCOUNT_B_CONTROL_formula` — B4_ACCOUNT_B_CONTROL: observed reservation equals gasLimit × maxFeePerGas: expected 330000000000000, observed 330000000000000

## 7. Provenance

Source of expectations: SUBMISSION_PROOF.md, reports/verification-report.json, reports/verification-report.md (produced by v1.1.0; never rewritten by this verifier).
