# Evidence

This folder holds the inputs of `npm run verify-historical`. None of it is a v1.1.0 file; the v1.1.0 evidence lives one level up and is never written to.

| File | What it is |
| :--- | :--- |
| `historical-manifest.json` | The six historical transactions exactly as the v1.1.0 report recorded them. This is the **expectation** the verifier checks against |
| `chain-evidence.json` | 90 recorded read-only RPC calls with their answers, captured from the chain on 2026-12-12 by `pharos-sponsor-guard v1.1.9`. This is what `--offline` replays |
| `checksums.sha256` | SHA-256 of the three v1.1.0 files, the manifest and the fixture |
| `reviewed-hex.txt` | The public 32-byte values in the fixture that no key name identifies, each with a comment. `npm run secret-scan` accepts exactly these |

## Where the manifest comes from

Every number in it is either copied from `reports/verification-report.json` or is the sum of numbers copied from it (the totals). The producer commit is taken from the repository history. A test compares every copied value with the report, so a transcription error cannot pass unnoticed.

## Integrity rule

Each line of `checksums.sha256` is `<sha256>  <path>`. Hashes are computed over CRLF→LF-normalised content, so a value is the same on any operating system and for any git `autocrlf` setting.

`verify-historical` hashes every listed file at the start of a run:

- a listed file that is present and **does not** match → the run is `FAIL` (exit `1`), whatever the chain says;
- a listed file that is **absent** (for example in an installed npm package, which does not ship the v1.1.0 files) → that check is `NOT_EXECUTED` and the summary line says so;
- the manifest and the fixture are always present and always checked.

## Check the hashes yourself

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

Run it from the repository root.

## Re-capturing the fixture

```bash
npm run verify-historical -- --write-fixture /tmp/chain-evidence.json
```

Compare the `calls` array with the committed fixture's. `capturedAt` and `rpcUrl` will differ; the calls should not. Observed on 12 Dec 2026: a second capture returned the same 90 calls, identical one by one. The fixture is sorted and de-duplicated when written, so re-capturing the same chain state yields the same file.

## Do not

- edit `historical-manifest.json` to make a run pass — the verifier reports the change as `FAIL` with expected and observed values;
- edit the fixture's answers;
- add a value to `reviewed-hex.txt` without checking what it is. Each of the 22 entries is the `r` or `s` of a sent transaction, an event topic, or a `payerData` word, and says so in its comment;
- treat the v1.1.0 files as regenerable. They are the submission's evidence and are not produced by any command in this repository.
