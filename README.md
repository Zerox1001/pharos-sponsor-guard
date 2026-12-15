# Pharos Sponsor Guard (`pharos-sponsor-guard`)

> **Track 2 submission — Build Gasless on Pharos (Step 2) · Pharos Atlantic Testnet `v0.19.0` · chain id `688689` · release `v1.1.12`**

A judge can replay the recorded historical evidence fixture in under a minute, with no private key, no funded wallet and no RPC call (this offline replay does not query the chain; for independent confirmation against the chain, run online `npm run verify-historical` or check the explorer):

```bash
npm ci
npm run verify-historical -- --offline
```

Expected: `Overall: PASS (exit code 0)` and six cases at `PASS`. The command replays a version-controlled recording of the chain's answers through the same code as the online mode, and states in its report that the chain was **not** queried.

**What the tool is.** A TypeScript CLI and SDK for Pharos native sponsored transactions (`0x53`) that

1. checks a transaction before broadcast and refuses the dangerous ones (`runPreflightGuard`, `guardedSend`),
2. works out who actually paid gas after inclusion, and says how sure it is (`attributeTransactionFee`),
3. reads `SponsorRegistry` vaults against the protocol water-level floor (`snapshotSponsorPools`).

![Pharos Sponsor Guard Terminal Demo](docs/demo.svg)

---

## The one thing to understand first

Two `0x53` outcomes share the same receipt status and differ in who pays.

**Same receipt status. Different fee payer. Different quota outcome.**

| | **A2** — sponsor declined | **B2** — sponsor approved, app reverted |
| :--- | :--- | :--- |
| What Account A sent | an allowed call with `value = 1 wei` added | `ReferenceApp.run(0)`, which reverts with `ZeroInput()` |
| Preflight verdict | `BLOCK` (`NonZeroValue`) | `BLOCK` (revert-drain risk) |
| `willPay` at execution | declined | approved |
| Receipt status | `0x0` | `0x0` |
| Gas paid by | Account A, ordinary balance | Sponsor vault |
| Account A paid | `0.000027399 PROS` | `0 PROS` |
| Account A's policy quota | unchanged at `0.01868 PROS` | `0.01835 → 0.01802 PROS` |
| Classification | `SPONSOR_DECLINED_SENDER_PAID` | `SPONSORED_APP_REVERT` |
| Evidence confidence | `CORROBORATED` | `CONFIRMED` (payer's `QuotaReserved` log) |
| Transaction | [`0x78fc0fd4…`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c) | [`0xbd4cdb73…`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc) |

Reading the receipt status alone does not tell these apart. B2 is the case a preflight should stop: the application reverted, and the sponsor still paid gas and charged quota.

![A2 Sponsor Decline vs B2 Sponsored Application Revert](docs/assets/fee-attribution-comparison.svg)

---

## Reproduce it yourself — four levels

Each level needs more than the one before. Levels 1–3 are keyless and spend nothing.

| Level | Needs | What you run | What it establishes |
| :--- | :--- | :--- | :--- |
| **1. Offline** | nothing | `npm ci` · `npm test` · `npm run judge-demo` · `npm run verify-historical -- --offline` | The recorded chain evidence matches the recorded expectations under this code; 180 tests pass with no network |
| **2. Read-only chain** | an RPC URL | `npm run verify-historical` · `npm run replay-proof` · `npm run verify -- --dry-run` · `npm run attribute 0x…` | The chain still serves the same answers today, and the preflight still predicts against live budgets |
| **3. Independent re-derivation** | your own RPC or explorer | Check the six hashes yourself; recompute `evidence/checksums.sha256`; re-capture the fixture with `--write-fixture` and diff it | Our recording is faithful, not just self-consistent |
| **4. New on-chain evidence** | funded A/B/C wallets, keys; **spends quota** | `npm run verify -- --confirm-live` | Optional. Not needed to evaluate this submission |

Details, expected output and exit codes: [docs/JUDGE-QUICKSTART.md](docs/JUDGE-QUICKSTART.md) and [docs/HISTORICAL-VERIFICATION.md](docs/HISTORICAL-VERIFICATION.md).

```bash
# Level 1 — no network, no keys
npm ci
npm test
npm run judge-demo                      # offline: simulated scenarios, labelled [SIMULATED], plus [HISTORICAL] replay
npm run verify-historical -- --offline  # offline: replay of the version-controlled evidence fixture

# Level 2 — read-only RPC calls; nothing is signed or broadcast
npm run verify-historical               # re-verifies the six historical transactions against the chain
npm run verify -- --dry-run             # preflight predictions for the A/B/C cases against live budgets
npm run secret-scan
```

The terminal screenshots below are real output captured on 10 Dec 2026 (v1.1.0 era); the CLI's wording has changed since.

![Preflight BLOCK prevents a ZeroInput() revert-drain even though willPay approves](docs/demo-preflight-block.png)

![Preflight ALLOW for a valid sponsored ReferenceApp.run(1) transaction](docs/demo-preflight-allow.png)

![Fee attribution: same receipt status (0x0), opposite fee bearers](docs/demo-attribution.png)

![Sponsor pool monitor: SponsorRegistry water-level margins](docs/demo-monitor.png)

---

## Historical evidence

Six transactions were sent on 10 Dec 2026 by release **v1.1.0** (commit `8335bf3`). They were **not** regenerated for v1.1.12; v1.1.12 re-reads them and checks them against what v1.1.0 recorded. The original files are immutable and checksummed: [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md), [reports/verification-report.json](reports/verification-report.json), [reports/verification-report.md](reports/verification-report.md).

> `SUBMISSION_PROOF.md` was generated by v1.1.0, apart from added notes (a B2 note and a historical-evidence note) and the corrected `--confirm-live` command. Its "Independent Reproduction Commands" section predates this release and lists the live command alongside the dry run. The current way to reproduce the evidence is `npm run verify-historical`, keyless, offline or read-only. The live command is optional.

| Case | Preflight | Classification | Fee bearer | Gas fee | Confidence | Transaction |
| :--- | :---: | :--- | :--- | ---: | :--- | :--- |
| **A1** identity spoof (C claims A in `payerData`) | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | sender (Account C) | `0.00002898 PROS` | CORROBORATED | [`0x71fc5de1…`](https://atlantic.pharosscan.xyz/tx/0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919) |
| **A2** value tamper (A adds `1 wei`) | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | sender (Account A) | `0.000027399 PROS` | CORROBORATED | [`0x78fc0fd4…`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c) |
| **B1** sponsored success (A, `run(1)`) | `ALLOW` | `SPONSORED_SUCCESS` | sponsor vault | `0.000034266 PROS` | CONFIRMED | [`0x4300d6c9…`](https://atlantic.pharosscan.xyz/tx/0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755) |
| **B2** sponsored app revert (A, `run(0)`) | `BLOCK` | `SPONSORED_APP_REVERT` | sponsor vault | `0.000034233 PROS` | CONFIRMED | [`0xbd4cdb73…`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc) |
| **B3** direct self-paid call (A, type `0x2`) | `ALLOW` | `SELF_PAID_DIRECT` | sender (Account A) | `0.000030319 PROS` | CONFIRMED | [`0xf7f94276…`](https://atlantic.pharosscan.xyz/tx/0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04) |
| **B4** Account B control (B, `run(1)`) | `ALLOW` | `SPONSORED_SUCCESS` | sponsor vault | `0.000034266 PROS` | CONFIRMED | [`0x47e53cba…`](https://atlantic.pharosscan.xyz/tx/0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987) |

- **Boundary 1 — identity and call isolation:** A1 and A2. The sponsor declined both; the senders paid their own gas and Account A's quota was not charged.
- **Boundary 2 — revert-drain attribution:** B2 and B3. B2 was approved and then reverted: the sponsor vault paid and quota was charged. B3 is the unsponsored comparison.
- **Control, not a boundary:** B4 is a clean sponsored success from Account B. Account B paid `0 PROS` from its ordinary balance; its own budget was charged `0.00033 PROS` upfront and settled at `0.000034266 PROS`.

**Two block ranges, both correct.** The v1.1.0 report gives its window as `#34314822 → #34314911`, and its final account snapshots carry `#34314914`, `#34314915` and `#34314916`. The final pool snapshot was read first; the three account snapshots were then taken as separate unpinned `latest` reads and landed on the next three blocks. v1.1.9 pins every observation to a block number and hash, and explains the ranges in its own report. See [docs/HISTORICAL-VERIFICATION.md](docs/HISTORICAL-VERIFICATION.md).

---

## Who paid gas? (`0x53` outcomes at a glance)

| Outcome | Receipt status | Who paid gas | Classification |
| :--- | :---: | :--- | :--- |
| Sponsored success | `0x1` | Sponsor vault | `SPONSORED_SUCCESS` |
| App-level revert after approval | `0x0` | Sponsor vault — and quota is still charged | `SPONSORED_APP_REVERT` |
| Sponsor declined at execution | `0x0` | Sender, ordinary balance | `SPONSOR_DECLINED_SENDER_PAID` |
| Not sponsored (type `0x2`) | any | Sender, ordinary balance | `SELF_PAID_DIRECT` |
| Known to the node, no receipt yet | — | not yet determined | `PENDING_NOT_INCLUDED` |
| Not known to the queried node | — | not determined from this node | `REJECTED_NOT_INCLUDED` |
| Evidence missing or contradictory | `0x0` | `UNRESOLVED` | `SPONSORED_UNRESOLVED` |

Every result carries an **evidence confidence** (`CONFIRMED`, `CORROBORATED`, `INFERRED`, `UNRESOLVED`), the list of evidence it rests on, and any conflicts. A value that could not be read is reported as unavailable, never as zero. Vocabulary and rules: [docs/EVIDENCE-MODEL.md](docs/EVIDENCE-MODEL.md).

---

## Why this tool exists

Pharos native sponsored transactions (`type 0x53`) have fee and quota behaviour that generic Ethereum tooling does not model:

1. **An approved transaction that reverts still charges the sponsor.** Sending a revert-prone `0x53` transaction drains sponsor budget.
2. **Receipts carry no payer field.** Who paid is derived from the `0x53` envelope, the receipt, the payer's events, and balances at block `N−1` and `N`.
3. **Vault eligibility depends on `SponsorRegistry` state.** A pending withdrawal or a paused registry invalidates sponsorships.
4. **Reservation is not settlement.** The policy reserves `gasLimit × maxFeePerGas` upfront and settles at `gasUsed × effectiveGasPrice`. For B2 that is `0.00033 PROS` reserved against `0.000034233 PROS` charged (about 9.64× for this transaction; the ratio differs per transaction and is not a protocol constant).

---

## Atlantic Testnet (`v0.19.0`) addresses

| Component | Address |
| :--- | :--- |
| Chain id / gas token | `688689` / `PROS` |
| SponsorRegistry | `0x6971878d08a820dcd2ac83a879752788ade4f6c5` |
| ChainConfig (`cfg()`) | `0x3100000000000000000000000000000000000000` |
| ChallengeSponsor (Step 2) | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` |
| ReferenceApp (Step 2 target) | `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` |
| FaucetSponsor (warmup) | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` |
| TargetedSponsor (allowlisted apps) | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` |
| `ISponsor` interface id | `0x1e0cf379` (`willPay(PaymentContext)`) |

`ChallengeSponsor` is the Step 2 per-wallet quota sponsor for `ReferenceApp.run(uint256)`. The Step 2 guide states grants of A `0.02 PROS`, B `0.01 PROS` and C `0 PROS`, `maxGasLimitPerTx = 300,000` and a `20 gwei` vault cap. The budgets observed during the v1.1.0 run (A `0.01868`, B `0.00934`, C `0 PROS` remaining) are consistent with those grants.

---

## Quick start

Requires Node `^22.12.0 || ^24.0.0 || >=26.0.0`. The `v1.1.12` release candidate was executed on Node `v22.24.0` (npm `10.9.9`) and Node `v26.14.0` (npm `11.21.3`), where all 180 tests, `verify-historical --offline`, read-only `verify-historical`, `replay-proof`, and `judge-demo` passed (GitHub Actions CI covers Node 22, 24, and 26 on push/PR).

```bash
npm ci
npm test          # 180 tests; no network, no keys
npm run build     # compiles the SDK and CLI to dist/
npm run demo      # offline demo with clearly labelled simulated data
```

To send transactions you need your own keys. Copy `.env.example` to `.env` and fill in your RPC endpoint, the target app calldata and your testnet keys. **Never commit `.env`.** Nothing in levels 1–3 above reads it.

---

## CLI

### `verify-historical` — re-verify the historical evidence

```bash
npm run verify-historical -- --offline   # replay the version-controlled fixture; no RPC
npm run verify-historical                # read-only: query the chain
npm run verify-historical -- --rpc <url> --out-json reports/h.json --out-md reports/h.md
```

| Exit code | Meaning |
| :---: | :--- |
| `0` | `PASS` — every mandatory assertion held for all six cases, both boundaries and the control |
| `1` | `FAIL` — at least one mandatory assertion did not hold, or an evidence file's checksum changed |
| `2` | `INCONCLUSIVE` — connected to the right chain, but some observation was missing or unusable |
| `3` | `ERROR` — the run could not verify anything: unreachable RPC, wrong chain id, malformed evidence, refused output path |

Reports go to `reports/historical-replay.*` (offline) or `reports/historical-verification.*` (online), never to the v1.1.0 files.

### `verify` — the A/B/C boundary suite

`npm run verify -- --dry-run` runs the preflight for every case against live budgets and reports **predictions only**; nothing is signed or sent. `npm run verify -- --confirm-live` sends real transactions and spends quota. It needs keys, is optional, and is refused without the flag.

| Exit code | Meaning |
| :---: | :--- |
| `0` | every case `PASS` |
| `1` | at least one case is not `PASS` (`FAIL`, `INCONCLUSIVE` or `NOT_EXECUTED`), the live gate was not given, or an output path pointed at protected evidence |

Each case reports one of `PASS`, `FAIL`, `INCONCLUSIVE`, `NOT_EXECUTED`, derived from its own assertions. A broadcast that fails without an answer from the node is `INCONCLUSIVE`: the transaction may have been accepted.

### Other commands

| Command | What it does |
| :--- | :--- |
| `npm run preflight -- --sender … --to … --data … --payer … --gas-limit …` | Six checks before broadcast. Exit `1` on `BLOCK`. `--json` supported. The nonce defaults to the **pending** nonce. |
| `npm run attribute -- 0xTxHash …` | Who paid gas, with evidence confidence, reasons and conflicts. `--json` supported. |
| `npm run monitor` | SponsorRegistry vault health, water-level margin, runway. `--watch --interval 15` to poll. |
| `npm run budget -- 0xAddr …` | `remainingBudgetWei` and ordinary balance, read at one pinned block. |
| `npm run dev -- decode 0x53f8…` | Decode a raw `0x53` envelope and recover the sender. |
| `npm run secret-scan` | Scan the workspace for private-key-shaped secrets (limits below). Exit `1` if one is found. |
| `npm run judge-demo` | The nine-step offline judge walkthrough. |
| `npm run replay-proof` | Read-only RPC replay of the six historical transactions via standalone attribution (queries the RPC; not offline). |

---

## Programmatic SDK

The package preserves backward-compatible exports across `v1.1.x` while adding attribution, nonce-coordination, and verification helpers. A runnable relayer integration is in [examples/guard-relayer.ts](examples/guard-relayer.ts); a sponsor with a different event scheme is handled in [examples/custom-adapter.ts](examples/custom-adapter.ts).

```ts
import {
  ATLANTIC_CONTRACTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
  createPharosClient,
  guardedSend,
  resolvePendingNonce,
  snapshotSponsorPools,
} from "pharos-sponsor-guard";

const client = createPharosClient();
const sender = "0xYourSenderAddress";

// 1. Next usable nonce: pending when the node supports it, latest otherwise (reported in `source`).
const nonce = await resolvePendingNonce(client, sender);

// 2. Broadcast only when the preflight and the vault check both pass.
const res = await guardedSend({
  client,
  senderPrivateKey: process.env.PRIVATE_KEY_A as `0x${string}`,
  tx: {
    chainId: PHAROS_ATLANTIC.chainId,
    nonce: BigInt(nonce.nonce),
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: 2_000_000_000n,
    gasLimit: 150_000n,
    to: ATLANTIC_CONTRACTS.referenceApp,
    value: 0n,
    data: REFERENCE_APP_CALLDATA.runSuccess,
    accessList: [],
    payer: ATLANTIC_CONTRACTS.challengeSponsor,
    payerData: "0x",
  },
});

// 3. Three separate questions, answered separately:
res.submission; // "NOT_SUBMITTED" | "ACCEPTED" | "REJECTED" | "UNKNOWN"
res.inclusion;  // "PENDING" | "INCLUDED" | "NOT_FOUND" | "UNKNOWN" | "NOT_APPLICABLE"
res.execution;  // "SUCCESS" | "REVERTED" | "UNKNOWN" | "NOT_APPLICABLE"

// 4. After a receipt: who paid, and how sure the tool is.
const fee = res.attribution; // set when a receipt was observed
fee?.evidenceConfidence; // "CONFIRMED" | "CORROBORATED" | "INFERRED" | "UNRESOLVED"
fee?.reasons;            // the evidence the classification rests on

// 5. Vault health.
const pools = await snapshotSponsorPools({
  client,
  sponsors: [{ address: ATLANTIC_CONTRACTS.challengeSponsor, label: "ChallengeSponsor" }],
});
```

`res.status` (`"blocked" | "broadcasted" | "confirmed" | "unconfirmed"`) and `res.broadcastState` are kept for existing callers. `broadcastState: "REJECTED"` has always meant "never submitted"; the new `submission` field separates a node's rejection from an unknown outcome.

---

## What is verified, and what is not

**Verified for this release, on this machine**

- 180 tests in 7 files pass; no test uses a network or a key. Twelve run the CLI and the example scripts end to end, against an in-process RPC that never accepts a transaction.
- `npm run verify-historical -- --offline` exits `0`; `npm run verify-historical` (read-only) and `npm run replay-proof` (read-only) exit `0`.
- Library coverage (`src/**` without the CLI entry): statements 92.00%, branches 82.03%, functions 93.02%, lines 92.62%. The CLI entry runs only as a child process, which the in-process instrumenter cannot see, so it is excluded from these numbers and covered by the end-to-end tests instead. The floor in `vitest.config.ts` is 91 / 80 / 92 / 92.
- The npm tarball (66 files) installs into a fresh project; its CLI and SDK import work there.
- The three v1.1.0 files and the two evidence inputs hash to the values in `evidence/checksums.sha256`.
- `npm run secret-scan` passes; `npm audit` reports 0 vulnerabilities.

**Not verified, or limited**

- **Remote CI has not been observed for this release.** The workflow is configured for Node 22, 24 and 26; no claim is made that it has run.
- **Everything was executed on Windows only.** Linux and macOS are untested; line-ending handling of the checksummed files is covered by the CRLF→LF normalisation, not by a run on those systems.
- **Execution-time traces.** The public RPC answers `debug_traceTransaction` with HTTP 403. A1 and A2 are therefore `CORROBORATED` (sender balance, quota and vault agree) rather than `CONFIRMED`; B1, B2 and B4 are `CONFIRMED` from the payer's own event.
- **The vault is shared.** Across the whole window the ChallengeSponsor vault moved by `0.000205497 PROS`; the three sponsor-paid transactions recorded here account for `0.000102765 PROS`. The remaining `0.000102732 PROS` belongs to other users of the vault and is reported as `UNEXPLAINED`, not attributed.
- **`secret-scan` is a pattern scan.** It looks for 32-byte hex values that nothing identifies as public, private-key assignments and `.env`-style files. It does not detect every possible encoding, keys split across lines, or secrets in binary files. A `PASS` means "nothing matching these patterns was found". Twenty-two public values in the evidence fixture (signature components and event topics that no key name identifies) are listed individually in `evidence/reviewed-hex.txt`; any other unexplained value fails the scan.
- **The security review in [docs/SECURITY.md](docs/SECURITY.md) is the authors' own.** It is not an independent audit, and it is not a claim that no vulnerabilities exist.
- **Live-send paths** (`npm run verify -- --confirm-live`, `examples/composition-relayer.ts`, `examples/identity-spoof-b.ts`) were not executed for this release: they spend quota. They are covered by simulated tests only.

---

## Documentation

- [Judge quickstart](docs/JUDGE-QUICKSTART.md) — the shortest path to checking this submission, requirement by requirement
- [Historical verification](docs/HISTORICAL-VERIFICATION.md) — what `verify-historical` checks, the six transactions, exit codes, the block ranges
- [Evidence model](docs/EVIDENCE-MODEL.md) — status and confidence vocabulary, the four `PASS`/`FAIL`/`INCONCLUSIVE`/`NOT_EXECUTED` rules, what "unavailable" means
- [Architecture](docs/ARCHITECTURE.md) · [Protocol](docs/PROTOCOL.md) · [Fee attribution](docs/FEE-ATTRIBUTION.md) · [Verification](docs/VERIFICATION.md) · [Security](docs/SECURITY.md)

---

## Project structure

```text
src/
├── protocol/            # constants, ABIs, 0x53 codec, PaymentContext encoder
├── rpc/client.ts        # viem client, raw JSON-RPC helpers, pending-nonce resolution
├── guard/               # 6-stage preflight, guardedSend (submission / inclusion / execution)
├── diagnostics/         # fee attribution: evidence collection + interpretation
├── monitor/             # SponsorRegistry vault health
├── security/            # workspace secret scanner
├── verify/              # assertions, evidence fixtures, historical verifier, runner, reports, output guard
├── cli.ts               # Commander entrypoint
└── index.ts             # public SDK exports
examples/                # judge-demo (offline), demo-offline (offline), custom-adapter (mocked), replay-proof (read-only RPC), guard-relayer, …
tests/                   # unit tests, CLI end-to-end (in-process fake RPC), evidence and historical replay
evidence/                # manifest of the six historical transactions, recorded chain evidence, checksums
reports/                 # v1.1.0 verification report (immutable); generated reports are git-ignored
```

---

## Security

- Never commit `.env`, private keys or seed phrases.
- Everything historical in this repository was produced on **Pharos Atlantic Testnet (`688689`)** with accounts controlled for this submission.
- To report a vulnerability, contact the Pharos team privately (see the challenge rules) or open a private security advisory on the repository.
