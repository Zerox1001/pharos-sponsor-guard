# Submission Fields — Pharos Sponsor Guard `v1.1.10`

**Target form:** https://forms.gle/MZh3wVj4VYKg8qb36 *(archive reference for published `v1.1.10`; see `SUBMISSION_FIELDS_v1.1.11.md` for the `v1.1.11` hardening release candidate)*

## 1. Project Name
`Pharos Sponsor Guard` (`pharos-sponsor-guard`)

## 2. Track
Track 2 — Reusable preflight tool or SDK

## 3. Repository URL
`https://github.com/Zerox1001/pharos-sponsor-guard`

## 4. Release Tag & Commit
- **Published release tag:** `v1.1.10` (`6f01aa295f668220b0cf878830c3ea7dbe025c3a`, CI run `49122588474` PASS across Node 22/24/26)
- **Previous baseline tag:** `v1.1.9` (`f1143b850a90e7d1ead75d97a4d3059250c7f836`)
- **Historical evidence producer:** `v1.1.0` (`8335bf3fcc800bee802396c7a9c4c5b7b8acef6f`)
- **Proof link:** `https://github.com/Zerox1001/pharos-sponsor-guard/blob/v1.1.10/SUBMISSION_PROOF.md`

## 5. 50-Word Summary
Pharos Sponsor Guard is a reusable TypeScript SDK and CLI for Pharos native `0x53` sponsored transactions. It detects predictable revert-drain and policy rejections before broadcast (`runPreflightGuard`, `guardedSend`), reconciles post-inclusion gas liability with explicit confidence tiers (`attributeTransactionFee`), monitors `SponsorRegistry` vaults, and replays six confirmed Atlantic transactions keylessly.

## 6. 100-Word Summary
Two failed Pharos `0x53` sponsored transactions can return the exact same `0x0` receipt status while charging opposite accounts. Pharos Sponsor Guard turns the challenge's sponsorship boundaries into reusable developer infrastructure: a preflight guard (`runPreflightGuard`, `guardedSend`) that blocks predictable revert-drain before broadcast, an evidence-based fee attribution and exact-wei reconciliation engine (`attributeTransactionFee`), a `SponsorRegistry` water-level monitor (`snapshotSponsorPools`), and a keyless historical verifier (`npm run verify-historical -- --offline` and read-only live RPC). All six `v1.1.0` Atlantic Testnet transactions—two quota boundaries plus an independent Account B control—reproduce deterministically with 151 passing tests and zero private keys.

## 7. 150-Word Summary
Pharos Sponsor Guard (`pharos-sponsor-guard`) is a reusable TypeScript SDK and CLI built for Pharos Atlantic Testnet (`688689`) native `0x53` sponsored transactions. Because a sponsor-declined transaction (A2) and an approved application revert (B2) both produce `status: 0x0` receipts despite charging opposite fee payers and consuming different policy quotas, naive receipt inspection misattributes gas liability. Sponsor Guard provides four modular capabilities: (1) preflight simulation and `guardedSend` to block predictable revert-drain and policy violations before signing; (2) post-inclusion fee attribution with explicit confidence tiers (`CONFIRMED`, `CORROBORATED`, `INFERRED`, `UNRESOLVED`) and exact `bigint` reconciliation (`sponsorPaid + senderPaid + unresolved === totalGas`); (3) `SponsorRegistry` vault and water-level monitoring; and (4) a keyless historical verifier (`npm run verify-historical`) supporting both offline fixture replay and read-only RPC verification of all six confirmed `v1.1.0` Atlantic transactions (two quota boundaries plus Account B's independent control), backed by 151 deterministic tests.

## 8. Confirmed On-Chain Transaction Hashes (`v1.1.0`, Atlantic Testnet `688689`)
- **A1 (Boundary 1 — Identity Spoof, `SPONSOR_DECLINED_SENDER_PAID`):** [`0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919`](https://atlantic.pharosscan.xyz/tx/0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919)
- **A2 (Boundary 1 — Value Tamper, `SPONSOR_DECLINED_SENDER_PAID`):** [`0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c)
- **B1 (Sponsored Success, `SPONSORED_SUCCESS`):** [`0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755`](https://atlantic.pharosscan.xyz/tx/0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755)
- **B2 (Boundary 2 — Sponsored App Revert, `SPONSORED_APP_REVERT`):** [`0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc)
- **B3 (Direct Self-Paid Comparison, `SELF_PAID_DIRECT`):** [`0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04`](https://atlantic.pharosscan.xyz/tx/0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04)
- **B4 (Independent Account B Control, `SPONSORED_SUCCESS`):** [`0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987`](https://atlantic.pharosscan.xyz/tx/0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987)

## 9. Keyless Judge Verification Commands
```bash
npm ci
npm run verify-historical -- --offline
npm run verify-historical
npm run judge-demo
npm test
```

## 10. Originality Note
Built on top of the official Step 2 challenge contracts (`ChallengeSponsor`, `SponsorRegistry`, `ReferenceApp`); converts the protocol's `0x53` sponsorship boundaries into a tested, installable TypeScript SDK, CLI, and keyless historical verifier.
