/**
 * Offline No-Keys Demo — Pharos Sponsor Guard (0x53)
 *
 * Runs with ZERO private keys and ZERO RPC network calls using MOCKED data
 * to demonstrate:
 *   1. Preflight Guard blocking a revert-prone 0x53 call (ReferenceApp.run(0) -> ZeroInput())
 *   2. Fee-Attribution Reconciler distinguishing two status=0x0 receipts:
 *      - SPONSORED_APP_REVERT (sponsor approved & paid gas)
 *      - SPONSOR_DECLINED_SENDER_PAID (sponsor declined; sender paid gas)
 *
 * Run:
 *   npm run demo
 */
import {
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  formatEther,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  ATLANTIC_CONTRACTS,
  CHALLENGE_SPONSOR_ABI,
  PHAROS_ATLANTIC,
  REFERENCE_APP_ABI,
  REFERENCE_APP_CALLDATA,
  attributeTransactionFee,
  runPreflightGuard,
} from "../src/index.js";

const MOCK_SENDER: Address = "0x1111111111111111111111111111111111111111";
const MOCK_PAYER: Address = ATLANTIC_CONTRACTS.challengeSponsor;
const MOCK_TARGET: Address = ATLANTIC_CONTRACTS.referenceApp;

async function main() {
  console.log("=================================================================");
  console.log("  pharos-sponsor-guard — OFFLINE DEMO [MOCKED DATA / NO KEYS]");
  console.log("=================================================================\n");

  // ── Demo 1: Blocked revert-drain transaction (ReferenceApp.run(0)) ───────
  const zeroInputRevert = encodeErrorResult({
    abi: REFERENCE_APP_ABI,
    errorName: "ZeroInput",
  });

  const preflightMockClient = {
    getBlock: async () => ({ number: 34_270_000n, baseFeePerGas: 1_000_000_000n }),
    getChainId: async () => Number(PHAROS_ATLANTIC.chainId),
    getTransactionCount: async () => 5,
    getCode: async ({ address }: { address: Address }) =>
      address.toLowerCase() === MOCK_PAYER.toLowerCase() ? "0x60806040" : "0x",
    getBalance: async () => 20_000_000_000_000_000n,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "lockedBalanceOf") return 410n * 10n ** 18n;
      if (functionName === "withdrawalOf") return [0n, 0n] as const;
      if (functionName === "paused") return false;
      if (functionName === "maxGasPriceOf") return 20_000_000_000n;
      throw new Error(`Unexpected readContract: ${functionName}`);
    },
    call: async ({ to }: { to: Address }) => {
      if (to.toLowerCase() === MOCK_PAYER.toLowerCase()) {
        // Sponsor willPay returns canonical true even though ReferenceApp.run(0) will revert!
        return {
          data: "0x0000000000000000000000000000000000000000000000000000000000000001",
        };
      }
      throw { shortMessage: "Execution reverted", data: zeroInputRevert };
    },
    estimateGas: async () => 25_000n,
  } as unknown as PublicClient;

  console.log("1) [MOCKED] Preflight Guard on revert-prone 0x53 call (ReferenceApp.run(0)):");
  const report = await runPreflightGuard({
    client: preflightMockClient,
    sender: MOCK_SENDER,
    tx: {
      chainId: PHAROS_ATLANTIC.chainId,
      nonce: 5n,
      maxPriorityFeePerGas: 0n,
      maxFeePerGas: 2_000_000_000n,
      gasLimit: 150_000n,
      to: MOCK_TARGET,
      value: 0n,
      data: REFERENCE_APP_CALLDATA.runRevert,
      accessList: [],
      payer: MOCK_PAYER,
      payerData: "0x",
    },
  });
  console.log(`   Verdict: ${report.verdict}`);
  for (const c of report.checks) {
    console.log(`   [${c.severity}] ${c.label}: ${c.summary}`);
  }

  // ── Demo 2: Fee attribution on status=0x0 receipt (Sponsor-billed revert) ─
  const txHash: Hex = ("0x" + "aa".repeat(32)) as Hex;
  const gasUsed = 34_233n;
  const gasPrice = 1_000_000_000n;
  const topics = encodeEventTopics({
    abi: CHALLENGE_SPONSOR_ABI,
    eventName: "QuotaReserved",
    args: { sender: MOCK_SENDER, nonce: 5n },
  }) as Hex[];
  const logData = encodeAbiParameters(
    [{ type: "uint256" }, { type: "uint256" }],
    [330_000_000_000_000n, 19_670_000_000_000_000n],
  );

  const attributionMockClient = {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_getTransactionByHash") {
        return {
          hash: txHash,
          type: "0x53",
          from: MOCK_SENDER,
          to: MOCK_TARGET,
          nonce: "0x5",
          value: "0x0",
          gas: "0x249f0",
          input: REFERENCE_APP_CALLDATA.runRevert,
          blockNumber: "0x20af000",
          blockHash: ("0x" + "bb".repeat(32)) as Hex,
          transactionIndex: "0x0",
          payer: MOCK_PAYER,
        };
      }
      if (method === "eth_getTransactionReceipt") {
        return {
          transactionHash: txHash,
          type: "0x53",
          status: "0x0",
          from: MOCK_SENDER,
          to: MOCK_TARGET,
          blockNumber: "0x20af000",
          blockHash: ("0x" + "bb".repeat(32)) as Hex,
          transactionIndex: "0x0",
          gasUsed: `0x${gasUsed.toString(16)}`,
          cumulativeGasUsed: `0x${gasUsed.toString(16)}`,
          effectiveGasPrice: `0x${gasPrice.toString(16)}`,
          logs: [{ address: MOCK_PAYER, topics, data: logData, logIndex: "0x0" }],
        };
      }
      throw new Error(`Unsupported RPC in offline demo: ${method}`);
    },
    getBlock: async () => ({ number: 0x20af000n, baseFeePerGas: gasPrice }),
    getBalance: async () => 20_000_000_000_000_000n,
    readContract: async ({ blockNumber }: { blockNumber: bigint }) =>
      blockNumber === 0x20af000n
        ? 410n * 10n ** 18n - gasUsed * gasPrice
        : 410n * 10n ** 18n,
  } as unknown as PublicClient;

  console.log("\n2) [MOCKED] Fee Attribution on reverted 0x53 receipt (status = 0x0):");
  const attr = await attributeTransactionFee(attributionMockClient, txHash);
  console.log(`   Classification:  ${attr.classification}`);
  console.log(`   Fee Bearer:      ${attr.feeBearer}`);
  console.log(`   Decision Source: ${attr.sponsorDecisionSource}`);
  console.log(`   Actual Fee:      ${formatEther(attr.totalFeeWei)} PROS`);
  console.log(`   Sender Delta:    ${formatEther(attr.senderOrdinaryDeltaWei ?? 0n)} PROS`);
  console.log(`   Quota Reserved:  ${formatEther(attr.quotaReservedWei ?? 0n)} PROS`);
  console.log("\n(All data above is mocked offline — zero keys and zero RPC calls used.)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
