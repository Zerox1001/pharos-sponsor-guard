# Submission Fields — Pharos Sponsor Guard `v1.1.12`

**Target form:** https://forms.gle/MZh3wVj4VYKg8qb36 *(manual submission after owner approves and publishes `v1.1.12`)*

## 1. Project Name
`Pharos Sponsor Guard` (`pharos-sponsor-guard`)

## 2. Track
Track 2 — Reusable preflight tool or SDK

## 3. Repository URL
`https://github.com/Zerox1001/pharos-sponsor-guard`

## 4. Release Tag & Provenance
- **Target release:** `v1.1.12` (branch `v1.1.12-rc`; built on top of published `v1.1.11` commit `bd6d26bd6776295f164551037c88d350fdf3a610`)
- **Historical evidence producer:** `v1.1.0` (`8335bf3fcc800bee802396c7a9c4c5b7b8acef6f`) — all 5 protected evidence files verified by `sha256sum -c evidence/checksums.sha256`
- **Proof link (once `v1.1.12` is published):** `https://github.com/Zerox1001/pharos-sponsor-guard/blob/v1.1.12/SUBMISSION_PROOF.md`

## 5. Summary
Same receipt status. Different fee payer. Different quota outcome. In Pharos native `0x53` sponsored transactions, a sponsor-declined transaction (A2) and an approved application revert (B2) both return receipt status `0x0`—yet A2 charges the sender (`0.000027399 PROS`, `0` quota) while B2 charges the sponsor vault (`0.000034233 PROS`) and consumes policy quota (`0.000330000 PROS`, ~9.64× actual gas).

Pharos Sponsor Guard (`v1.1.12`) packages these boundaries into a reusable TypeScript SDK and CLI: preflight simulation (`runPreflightGuard`, `guardedSend`) with in-process nonce coordination and advisory sender decline-gas reserve checks; strict EIP-2 low-s `0x53` decoding (`decodeSponsoredTx`); post-inclusion fee attribution with conservative same-block sibling conflict detection, `sponsorWillPay` + nested `callTracer` parsing, confidence tiers (`CONFIRMED`, `CORROBORATED`, `INFERRED`, `UNRESOLVED`), and exact-wei reconciliation (`sponsorPaid + senderPaid + unresolved = totalGas`); a `SponsorRegistry` water-level monitor (`snapshotSponsorPools`); and a keyless historical verifier.

The six original Atlantic Testnet (`688689`) transactions—two quota boundaries plus a separate Account B control—were produced by `v1.1.0` against `ChallengeSponsor`. Offline replay (`npm run verify-historical -- --offline`) replays the recorded evidence fixture without querying the chain; online confirmation (`npm run verify-historical`) queries the chain read-only with 0 private keys, 0 transactions broadcast, and 0 PROS spent (179/179 deterministic tests passing).

## 6. Confirmed On-Chain Transaction Hashes (`v1.1.0`, Atlantic Testnet `688689`)
- **A1 (Boundary 1 — Identity Isolation / Spoof, `SPONSOR_DECLINED_SENDER_PAID`):** [`0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919`](https://atlantic.pharosscan.xyz/tx/0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919)
- **A2 (Boundary 1 — Call Isolation / Value Tamper, `SPONSOR_DECLINED_SENDER_PAID`):** [`0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c)
- **B1 (Sponsored Success, `SPONSORED_SUCCESS`):** [`0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755`](https://atlantic.pharosscan.xyz/tx/0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755)
- **B2 (Boundary 2 — Sponsored Application Revert, `SPONSORED_APP_REVERT`):** [`0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc)
- **B3 (Direct Self-Paid Comparison, `SELF_PAID_DIRECT`):** [`0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04`](https://atlantic.pharosscan.xyz/tx/0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04)
- **B4 (Separate Account B Control, `SPONSORED_SUCCESS`):** [`0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987`](https://atlantic.pharosscan.xyz/tx/0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987)

## 7. Keyless Judge Verification Commands
```bash
npm ci
npm run build
npm test
npm run judge-demo
npm run verify-historical -- --offline
```

Read-only network verification (0 private keys, 0 broadcasts, 0 PROS spent):
```bash
npm run verify-historical
npm run verify -- --dry-run
```
