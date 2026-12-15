/**
 * Keyless read-only RPC replay (not offline) of the historical v1.1.0 boundary
 * proof using the CURRENT attribution code. No keys, no broadcasts, no quota
 * spent: it queries an Atlantic RPC for the six published transactions/receipts
 * (and archive state when the RPC serves it) and checks each classification
 * against the expected outcome recorded in SUBMISSION_PROOF.md.
 *
 * This bridges the v1.1.0-proof / current-code gap for judges: run it on any
 * checkout to re-derive every classification against the RPC.
 *
 * Usage:
 *   npm run replay-proof            # uses PHAROS_RPC_URL or the public Atlantic RPC
 *   PHAROS_RPC_URL=... npm run replay-proof
 *
 * Output: console table + reports/replay-proof.json (gitignored).
 * Exit code is non-zero if any case does not match its expected classification.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { formatEther, type PublicClient } from "viem";
import {
  attributeTransactionFee,
  type EvidenceConfidence,
  type FeeClassification,
} from "../src/diagnostics/feeAttribution.js";
import { createPharosClient } from "../src/rpc/client.js";

export interface ReplayCase {
  label: string;
  hash: string;
  expected: FeeClassification;
}

/** The six historical v1.1.0 boundary/control transactions (unchanged). */
export const HISTORICAL_REPLAY_CASES: ReplayCase[] = [
  {
    label: "B4 Account B control",
    hash: "0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987",
    expected: "SPONSORED_SUCCESS",
  },
  {
    label: "A1 identity spoof (C claims A in payerData)",
    hash: "0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919",
    expected: "SPONSOR_DECLINED_SENDER_PAID",
  },
  {
    label: "A2 tamper (value=1 wei)",
    hash: "0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c",
    expected: "SPONSOR_DECLINED_SENDER_PAID",
  },
  {
    label: "B1 sponsored success (A)",
    hash: "0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755",
    expected: "SPONSORED_SUCCESS",
  },
  {
    label: "B2 revert-drain (A, run(0))",
    hash: "0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc",
    expected: "SPONSORED_APP_REVERT",
  },
  {
    label: "B3 direct willPay call (A)",
    hash: "0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04",
    expected: "SELF_PAID_DIRECT",
  },
];

export interface ReplayRow {
  label: string;
  hash: string;
  expected: FeeClassification;
  classification: FeeClassification | null;
  feeBearer: string | null;
  evidenceConfidence: EvidenceConfidence | null;
  evidenceState: string | null;
  sponsorDecisionSource: string | null;
  quotaReservedWei: string | null;
  totalFeeWei: string | null;
  senderOrdinaryDeltaWei: string | null;
  match: boolean;
  error?: string;
}

/** Standalone (no snapshot) replay — archive reads may be pruned on some RPCs;
 *  rows then honestly report their classification, evidenceConfidence, and evidenceState as-is. */
export async function replayProof(
  client: PublicClient,
  cases: ReplayCase[] = HISTORICAL_REPLAY_CASES,
): Promise<ReplayRow[]> {
  const rows: ReplayRow[] = [];
  for (const c of cases) {
    try {
      const r = await attributeTransactionFee(client, c.hash as `0x${string}`);
      rows.push({
        label: c.label,
        hash: c.hash,
        expected: c.expected,
        classification: r.classification,
        feeBearer: r.feeBearer,
        evidenceConfidence: r.evidenceConfidence,
        evidenceState: r.evidenceState,
        sponsorDecisionSource: r.sponsorDecisionSource,
        quotaReservedWei: r.quotaReservedWei?.toString() ?? null,
        totalFeeWei: r.totalFeeWei.toString(),
        senderOrdinaryDeltaWei: r.senderOrdinaryDeltaWei?.toString() ?? null,
        match: r.classification === c.expected,
      });
    } catch (err) {
      rows.push({
        label: c.label,
        hash: c.hash,
        expected: c.expected,
        classification: null,
        feeBearer: null,
        evidenceConfidence: null,
        evidenceState: null,
        sponsorDecisionSource: null,
        quotaReservedWei: null,
        totalFeeWei: null,
        senderOrdinaryDeltaWei: null,
        match: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return rows;
}

export function formatReplayRowLine(r: ReplayRow): string {
  return `     classification=${r.classification ?? `ERROR: ${r.error}`} expected=${r.expected} feeBearer=${r.feeBearer} confidence=${r.evidenceConfidence} evidenceState=${r.evidenceState} source=${r.sponsorDecisionSource}`;
}

async function main() {
  const client = createPharosClient(process.env.PHAROS_RPC_URL);
  console.log("pharos-sponsor-guard — keyless historical replay (read-only RPC, not offline, no broadcasts)");
  console.log("Cases: B2 vs A1/A2 (same receipt status 0x0, opposite fee bearers) + B control\n");
  const rows = await replayProof(client);
  for (const r of rows) {
    console.log(
      `${r.match ? "PASS" : "FAIL"} ${r.label}`,
    );
    console.log(formatReplayRowLine(r));
    if (r.totalFeeWei !== null) {
      console.log(
        `     gasCharged=${formatEther(BigInt(r.totalFeeWei))} PROS quotaReserved=${r.quotaReservedWei !== null ? `${formatEther(BigInt(r.quotaReservedWei))} PROS` : "n/a"} senderDelta=${r.senderOrdinaryDeltaWei !== null ? `${formatEther(BigInt(r.senderOrdinaryDeltaWei))} PROS` : "n/a"}`,
      );
    }
    console.log(`     https://atlantic.pharosscan.xyz/tx/${r.hash}`);
  }
  const outPath = "reports/replay-proof.json";
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(
    outPath,
    JSON.stringify(
      {
        generatedBy: "replay-proof (read-only RPC, not offline, standalone attribution, no snapshot)",
        cases: rows,
      },
      null,
      2,
    ),
  );
  const passed = rows.filter((r) => r.match).length;
  console.log(`\nReplay: ${passed}/${rows.length} matched expected classifications. Evidence: ${outPath}`);
  if (passed !== rows.length) process.exitCode = 1;
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]!).href;
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
