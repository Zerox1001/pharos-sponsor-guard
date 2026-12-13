# Clean-Room Consumer SDK & CLI Validation (`v1.1.10`)

- **Artifact tested:** `pharos-sponsor-guard-1.1.10.tgz` (packed via `npm pack`, installed into an isolated temporary directory outside the repository).
- **CLI `--version`:** `1.1.10` (exit `0`).
- **CLI `verify-historical --offline`:** `Overall: PASS (exit code 0)`, 0 private keys, 0 transactions broadcast, 0 PROS consumed.
- **Public ESM SDK imports:** `runPreflightGuard`, `guardedSend`, `attributeTransactionFee`, `snapshotSponsorPools`, `PHAROS_ATLANTIC` (`chainId: 688689n`) all resolved cleanly from `"pharos-sponsor-guard"` without accessing repository-internal paths.
- **Note:** Automated clean-room validation confirms installability and public exports; it is not claimed as independent third-party adoption.
