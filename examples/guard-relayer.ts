/**
 * Reusable Relayer Guard Example — Pharos Sponsored Transactions (0x53)
 *
 * Demonstrates how any dApp backend or relayer can integrate `pharos-sponsor-guard`
 * to block revert-drains and policy violations BEFORE signing/broadcasting a 0x53 tx.
 *
 * Run (read-only):
 *   npx tsx examples/guard-relayer.ts 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf
 */
import { pathToFileURL } from "node:url";
import { formatEther, getAddress, type Address, type Hex, type PublicClient } from "viem";
import {
  ATLANTIC_CONTRACTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
  createPharosClient,
  resolvePendingNonce,
  runPreflightGuard,
} from "../src/index.js";

export async function guardSponsoredRequest(params: {
  sender: Address;
  to: Address;
  data: Hex;
  payer?: Address;
  gasLimit?: bigint;
  client?: PublicClient;
  /** L8: aligned with guardedSend defaults — WARN verdicts block unless explicitly allowed. Default false. */
  allowWarn?: boolean;
}) {
  const client = params.client ?? createPharosClient();
  const payer = params.payer ?? ATLANTIC_CONTRACTS.challengeSponsor;
  // Pending nonce first (latest as an explicit fallback) — the same policy the
  // preflight's own nonce check applies.
  const [nonce, block] = await Promise.all([
    resolvePendingNonce(client, params.sender),
    client.getBlock({ blockTag: "latest" }),
  ]);

  const baseFee = block.baseFeePerGas ?? 1_000_000_000n;
  const report = await runPreflightGuard({
    client,
    sender: params.sender,
    tx: {
      chainId: PHAROS_ATLANTIC.chainId,
      nonce: BigInt(nonce.nonce),
      maxPriorityFeePerGas: 0n,
      maxFeePerGas: (baseFee * 12n) / 10n + 1_000_000_000n,
      gasLimit: params.gasLimit ?? 150_000n,
      to: params.to,
      value: 0n,
      data: params.data,
      accessList: [],
      payer,
      payerData: "0x",
    },
  });

  const vaultCheck = report.checks.find((c) => c.id === "vault_eligibility");
  const vaultNotPass = vaultCheck && vaultCheck.severity !== "PASS";
  const blockingWarn = report.checks.some(
    (c) => c.severity === "WARN" && c.id !== "sender_decline_gas",
  );
  const warnBlocked = !params.allowWarn && report.verdict === "WARN" && blockingWarn;

  if (report.verdict === "BLOCK" || vaultNotPass || warnBlocked) {
    const reasons = report.checks
      .filter(
        (c) =>
          c.severity === "FAIL" ||
          (c.id === "vault_eligibility" && c.severity !== "PASS") ||
          (warnBlocked && c.severity === "WARN" && c.id !== "sender_decline_gas"),
      )
      .map((c) => `${c.id}: ${c.summary}`);
    return { approved: false, reasons, report };
  }

  return {
    approved: true,
    worstCasePros: formatEther(report.worstCaseSponsorLiabilityWei),
    recommendedGasLimit: report.recommendedGasLimit,
    report,
  };
}

async function main() {
  const senderArg =
    process.argv[2] ?? "0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf";
  const sender = getAddress(senderArg);

  console.log("1) Checking valid ReferenceApp.run(1) request...");
  const ok = await guardSponsoredRequest({
    sender,
    to: ATLANTIC_CONTRACTS.referenceApp,
    data: REFERENCE_APP_CALLDATA.runSuccess,
  });
  console.log(
    ok.approved
      ? `   ALLOW — no predictable sponsorship failure found under simulated state (worst-case reserve: ${ok.worstCasePros} PROS; inclusion and execution are not guaranteed)`
      : `   BLOCK — ${ok.reasons?.join(" | ")}`,
  );

  console.log("\n2) Checking revert-prone ReferenceApp.run(0) request...");
  const bad = await guardSponsoredRequest({
    sender,
    to: ATLANTIC_CONTRACTS.referenceApp,
    data: REFERENCE_APP_CALLDATA.runRevert,
  });
  console.log(
    bad.approved
      ? `   ALLOW`
      : `   BLOCK — predictable application revert detected before broadcast. Reasons: ${bad.reasons?.join(" | ")}`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
