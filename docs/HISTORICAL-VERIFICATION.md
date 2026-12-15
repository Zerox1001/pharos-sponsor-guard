# Historical verification

`npm run verify-historical` re-checks six transactions that were sent on 10 Dec 2026 by release **v1.1.0** (commit `8335bf3`). It is keyless and read-only.

- The transactions were **not** regenerated for later releases (`v1.1.9`–`v1.1.12`) and are not presented as their transactions.
- The v1.1.0 report was **not** rewritten. Its files are immutable and checksummed.
- The verifier's own output goes to separate files.

## What it does

1. Loads the **manifest** ([evidence/historical-manifest.json](../evidence/historical-manifest.json)): the six transactions exactly as the v1.1.0 report recorded them — hash, block, sender, payer, status, gas, fee, fee bearer, quota before and after. This is the *expectation*.
2. Obtains the **evidence**: online, by read-only RPC calls; offline, by replaying [evidence/chain-evidence.json](../evidence/chain-evidence.json), a recording of those same calls' answers. Both modes run the same collection and assertion code.
3. Compares the two, assertion by assertion, and derives one status per case, per group and overall.
4. Reconciles the money in exact integers.
5. Hashes the evidence files and compares with [evidence/checksums.sha256](../evidence/checksums.sha256).

Every observation is pinned to a block number **and** block hash: the transaction's block `N`, `N−1`, or the block heights stated in the v1.1.0 report.

## The six transactions

| Case | Block | Type | Sender | Status | Fee (wei) | Paid by | Confidence |
| :--- | ---: | :---: | :--- | :---: | ---: | :--- | :--- |
| A1 identity spoof | 34314836 | `0x53` | C | `0x0` | 28980000000000 | sender | CORROBORATED |
| A2 value tamper | 34314854 | `0x53` | A | `0x0` | 27399000000000 | sender | CORROBORATED |
| B1 sponsored success | 34314872 | `0x53` | A | `0x1` | 34266000000000 | sponsor vault | CONFIRMED |
| B2 sponsored app revert | 34314883 | `0x53` | A | `0x0` | 34233000000000 | sponsor vault | CONFIRMED |
| B3 direct self-paid call | 34314897 | `0x2` | A | `0x1` | 30319000000000 | sender | CONFIRMED |
| B4 Account B control | 34314907 | `0x53` | B | `0x1` | 34266000000000 | sponsor vault | CONFIRMED |

Groups: **Boundary 1** = A1 + A2, **Boundary 2** = B2 + B3, **control** = B4.

## Assertions per case

| Assertion | Mandatory | Compares |
| :--- | :---: | :--- |
| `tx_hash`, `tx_type`, `sender`, `target`, `sponsor`, `block_number` | yes | The transaction envelope with the manifest |
| `execution_status` | yes | Receipt status |
| `fee_wei` | yes | `gasUsed × effectiveGasPrice` with the recorded fee |
| `classification`, `fee_bearer` | yes | The current attribution engine's answer with the record |
| `sponsor_approval` or `sponsor_decline` | yes | What the payer did at execution |
| `quota_reserved_log_wei` | yes | The payer's `QuotaReserved` event |
| `quota_reservation_wei` | yes | Quota consumed `N−1 → N` |
| `reservation_formula_wei` | no | `gasLimit × maxFeePerGas` against the reserved amount |
| `quota_before_wei`, `quota_after_wei` | yes | `remainingBudgetWei` at `N−1` and `N` |
| `sender_balance_delta_wei` | yes | Sender's ordinary balance `N−1 → N`. A recorded `0` is reproduced only by an observed `0` |
| `vault_delta_wei` | no | Sponsor vault `N−1 → N` (a block-level aggregate) |
| `trace_availability` | informational | Whether an execution-time trace was obtained. `NOT_EXECUTED` when the RPC refused it |
| `evidence_confidence` | no | `INCONCLUSIVE` if the engine could not resolve the case |
| `identity_quota_unchanged` (A1 only) | yes | The spoofed identity's budget before and after A1 |

Across the whole window, the same is checked for each of Accounts A, B and C (nonce, balance, budget at the initial and final snapshots) and for the vault at the initial and final pool snapshots.

## Exit codes

| Code | Overall | Meaning |
| :---: | :--- | :--- |
| `0` | `PASS` | Every mandatory assertion is `PASS` |
| `1` | `FAIL` | At least one mandatory assertion is `FAIL` — the chain disagrees with the record, an expectation was changed, or a file's checksum changed |
| `2` | `INCONCLUSIVE` | No mandatory assertion failed, but at least one could not be evaluated: an observation was missing or unusable |
| `3` | `ERROR` | The run verified nothing: the RPC could not be reached, it reports another chain id, the evidence is malformed, or an output path points at protected evidence |

The rules, in order: any mandatory `FAIL` → `FAIL`; else any mandatory status other than `PASS` → `INCONCLUSIVE`; else `PASS`. Optional assertions never change the overall status; they are listed in the report.

## Offline and online

| | `--offline` | default (online) |
| :--- | :--- | :--- |
| Network | none | read-only RPC calls |
| Source of evidence | `evidence/chain-evidence.json` | the chain |
| `Mode` in the report | `OFFLINE_REPLAY` | `READ_ONLY` |
| Default output | `reports/historical-replay.json`, `.md` | `reports/historical-verification.json`, `.md` |
| Establishes | the recording and the expectations agree under this code | the chain still serves those answers |

Given the same answers, the two reports are identical apart from `mode` and `generatedAt` (a test checks this).

**Which RPC calls are allowed offline.** Exactly those recorded in the fixture, keyed by action and arguments. Anything else raises "no recorded response", which the run reports as an unavailable observation rather than guessing. Addresses are matched case-insensitively.

## The fixture

`evidence/chain-evidence.json` holds 90 recorded calls with their answers. It was captured from the chain with:

```bash
npm run verify-historical -- --write-fixture evidence/chain-evidence.json
```

To check that it is faithful, capture it again to another path and compare the `calls` arrays. They should be equal; `capturedAt` and `rpcUrl` differ. Big integers are stored as `{"$bigint":"<decimal>"}` so nothing loses precision, and ABI fragments are not recorded.

## The two block ranges

The v1.1.0 report states its window as `#34314822 → #34314911`, and its final account snapshots carry blocks `#34314914`, `#34314915` and `#34314916`. Both are right.

| Observation | Blocks |
| :--- | :--- |
| Report window as stated | `#34314822 → #34314911` |
| Transaction execution | `#34314836 → #34314907` |
| Account snapshots, initial | `#34314826 → #34314827` |
| Account snapshots, final | `#34314914`, `#34314915`, `#34314916` |
| Everything together | `#34314822 → #34314916` |

v1.1.0 read its final pool snapshot at `#34314911` (timestamp 1796902770) and then took the three final account snapshots as separate unpinned `latest` reads, which landed on the next three blocks (timestamps 1796902772–1796902774). Nothing was rewritten to hide this; the verifier's report explains it from the recorded block identities.

## Financial reconciliation

All arithmetic is in integer wei.

- **Totals.** Gas expenditure `189463000000000`; sponsor-paid `102765000000000` (B1 + B2 + B4); sender-paid `86698000000000` (A1 + A2 + B3); quota consumed `990000000000000` (B1, B2 and B4 at `0.00033 PROS` reserved each). A total is reported only when every transaction contributed; if one fee is missing the total is `unknown`, not smaller.
- **Reservation versus settlement.** For B2: reserved `0.00033 PROS` (`150000 gas × 2.2 gwei`), charged `0.000034233 PROS` (`34233 gas × 1 gwei`), a ratio of `9.6398`. The ratio is a property of that transaction, not a protocol constant.
- **Accounts.** For each of A, B and C: nonce change equals the number of transactions sent; balance change equals the sum of fees it paid itself; budget change equals the quota it consumed.
- **The vault is shared.** Across `#34314823 → #34314911` the ChallengeSponsor vault moved by `205497000000000 wei`. The three sponsor-paid transactions recorded here account for `102765000000000 wei`. The remaining `102732000000000 wei` is reported as `UNEXPLAINED`; it belongs to other users of the vault and is not attributed.

## Protected files

Three paths are refused as output in every mode: `SUBMISSION_PROOF.md`, `reports/verification-report.json`, `reports/verification-report.md`. The refusal happens before any RPC call is made. The three files, the manifest and the fixture are listed in `evidence/checksums.sha256` and hashed at the start of every run. See [evidence/README.md](../evidence/README.md).

## Options

```text
--offline              replay the fixture; no RPC
--rpc <url>            RPC endpoint (read-only). Only its scheme and host are ever printed
--out-json <path>      JSON report
--out-md <path>        Markdown report
--write-fixture <path> online only: record the RPC answers as a fixture
```
