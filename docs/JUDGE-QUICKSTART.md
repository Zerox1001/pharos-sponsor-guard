# Judge quickstart

The shortest path to checking this submission. Everything here is **keyless**, sends **no transaction** and spends **no quota**.

Times are from the reference machine and are indicative only.

## 1. One command, no network

```bash
npm ci
npm run verify-historical -- --offline
echo $?     # 0
```

The last lines should read:

```text
Boundary 1 — Identity & Call Isolation              PASS
Boundary 2 — Revert-Drain Attribution               PASS
Account B Control (not a boundary)                  PASS
…
Overall: PASS (exit code 0)
```

The header states `Mode: OFFLINE REPLAY (version-controlled evidence fixture; the chain was NOT queried)`. This proves that the recorded evidence and the recorded expectations agree **under this code**. It does not by itself prove the recording is faithful; that is step 2.

## 2. The same check against the chain (read-only)

```bash
npm run verify-historical
echo $?     # 0
```

Same output with `Mode: READ-ONLY`. This re-reads the six transactions from an RPC and checks them against the v1.1.0 record. Only `eth_chainId`, `eth_getBlockByNumber`, `eth_getBalance`, `eth_getTransactionCount`, `eth_call`, `eth_getTransactionByHash` and `eth_getTransactionReceipt` are used, plus an attempt at `debug_traceTransaction` (which the public endpoint refuses). Nothing is signed or sent.

Use your own endpoint if you prefer: `npm run verify-historical -- --rpc https://your-rpc`. An endpoint on another chain id is refused (exit `3`).

## 3. Tests and the guided demo

```bash
npm test            # 179 tests, no network, no keys
npm run judge-demo  # the nine-step walkthrough, offline
```

## 4. Compare with your own view of the chain

The six transaction hashes are in [evidence/historical-manifest.json](../evidence/historical-manifest.json). Open any of them in an explorer or query your own RPC and compare block number, status, sender and payer with the table in the [README](../README.md#historical-evidence). To check that no evidence file was edited:

```bash
node -e '
const { createHash } = require("node:crypto"), { readFileSync } = require("node:fs");
for (const p of process.argv.slice(1)) {
  const text = readFileSync(p, "utf8").split("\r\n").join("\n");
  console.log(`${createHash("sha256").update(text).digest("hex")}  ${p}`);
}' SUBMISSION_PROOF.md reports/verification-report.json reports/verification-report.md \
  evidence/historical-manifest.json evidence/chain-evidence.json \
  | diff - <(grep -v "^#" evidence/checksums.sha256) && echo "checksums match"
```

## How the submission maps to the challenge's requirements

| Requirement | Where it is met | How to check |
| :--- | :--- | :--- |
| Two boundaries | **Boundary 1** — identity and call isolation (A1, A2). **Boundary 2** — revert-drain attribution (B2, with B3 as the unsponsored comparison). | The two `Boundary …` lines in the output of step 1 |
| At least one boundary with on-chain evidence: a receipt, or the sponsor's `remainingBudgetWei` at stated block heights before and after | Both boundaries have receipts. `remainingBudgetWei` is also read at explicit blocks: Account A at `#34314835 → #34314836` (A1) `0.01868 → 0.01868 PROS`; at `#34314853 → #34314854` (A2) `0.01868 → 0.01868`; at `#34314882 → #34314883` (B2) `0.01835 → 0.01802 PROS` | Assertions `quota_before_wei`, `quota_after_wei` and `identity_quota_unchanged` in `reports/historical-replay.json` |
| One successful control transaction from Account B that is **not** a boundary | B4 — reported under `Account B Control (not a boundary)`, in its own group of kind `control` | The `Account B Control` line; `groups[].kind` in the JSON |
| `SUBMISSION_PROOF.md` | [SUBMISSION_PROOF.md](../SUBMISSION_PROOF.md) — the original v1.1.0 document, unedited (checksum in step 4) | Step 4 |
| Evidence files | `reports/verification-report.json`, `reports/verification-report.md`, `evidence/` | Step 4 |
| No private keys | `Private keys required 0 · Transactions broadcast 0 · Quota consumed 0 PROS` in the output; `npm run secret-scan` | Step 1; `npm run secret-scan` |
| Source | This repository; `npm ci && npm run build` compiles it | — |

## The nine-step demo (`npm run judge-demo`)

Every line is labelled by where its data comes from. A captured run is in [judge-demo-transcript.txt](judge-demo-transcript.txt); it is the script for a screen recording.

| Step | Label | What it shows |
| :--- | :--- | :--- |
| 1 | `[CONCEPT]` | Sponsorship authorisation and execution are separate events |
| 2 | `[SIMULATED]` | Preflight for a valid sponsored call: `ALLOW` |
| 3a | `[SIMULATED]` | Preflight for a request the sponsor rejects: `BLOCK`, with the sponsor's own reason |
| 3b | `[SIMULATED]` | Preflight for a call that reverts although the sponsor would approve: `BLOCK` (revert-drain risk) |
| 4a | `[SIMULATED]` | Attribution of an approved, reverted transaction: sponsor vault pays |
| 4b | `[SIMULATED]` | Attribution of a declined transaction: sender pays, no quota |
| 4c | `[HISTORICAL]` | A2 versus B2, computed by the SDK from the recorded chain evidence |
| 5 | `[HISTORICAL]` | Quota reserved upfront versus gas actually charged, for B2 |
| 6 | `[HISTORICAL]` | The Account B control transaction |
| 7 | `[SIMULATED]` | Sponsor-pool monitoring against the water level |
| 8 | `[READ-ONLY]` | How to re-verify all six transactions yourself |
| 9 | — | Using the SDK in your own code |

## If something does not match

| What you see | What it means |
| :--- | :--- |
| `Overall: PASS`, exit `0` | Every mandatory assertion held for all six cases |
| `Overall: FAIL`, exit `1` | A mandatory assertion did not hold, or an evidence file's checksum changed. The `[FAIL]` lines name the assertion, the expected value and the observed value |
| `Overall: INCONCLUSIVE`, exit `2` | Connected to the right chain, but an observation was missing or unusable. `[INCONCLUSIVE]` lines name it |
| Exit `3` | Nothing was verified: unreachable RPC, another chain id, malformed evidence, or an output path that would overwrite protected evidence |
| `trace_availability` is `NOT_EXECUTED` in the assertion table | The RPC refused `debug_traceTransaction` (the public endpoint does, with HTTP 403). This is evidence not obtained, not a finding; the case is decided by the payer's event and the balance, quota and vault reads |
| `Evidence file integrity   PASS — 3 of 6 check(s) not executed` | You are running from an installed npm package, which does not ship the v1.1.0 files. Run from the repository to check them |

See [HISTORICAL-VERIFICATION.md](HISTORICAL-VERIFICATION.md) for the full list of assertions and [EVIDENCE-MODEL.md](EVIDENCE-MODEL.md) for the vocabulary.
