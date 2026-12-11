/**
 * Judge Demo — offline, key-less, zero RPC.
 *
 * Covers, with MOCKED clients:
 *   1. Successful sponsorship preflight (ALLOW)
 *   2. Sponsor rejection preflight (BLOCK, InsufficientBudget)
 *   3. Application-level revert preflight (BLOCK, revert-drain guard)
 *   4. Fee attribution: sponsor-billed revert vs sender-paid decline
 *      (identical status=0x0, opposite fee bearers; quota protection shown
 *      by the unchanged quota on the declined case)
 *   5. Account B control — HISTORICAL on-chain evidence only (v1.1.0),
 *      clearly labeled; nothing here generates new chain evidence.
 *
 * Run: npm run judge-demo
 */
import { pathToFileURL } from "node:url";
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
  CHALLENGE_DECISION_NAMES,
  CHALLENGE_SPONSOR_ABI,
  PHAROS_ATLANTIC,
  REFERENCE_APP_ABI,
  REFERENCE_APP_CALLDATA,
  attributeTransactionFee,
  runPreflightGuard,
  type SponsoredTxUnsigned,
} from "../src/index.js";

const SENDER: Address = "0x1111111111111111111111111111111111111111";
const HISTORICAL_B_CONTROL =
  "0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987";

function baseTx(overrides: Partial<SponsoredTxUnsigned> = {}): SponsoredTxUnsigned {
  return {
    chainId: PHAROS_ATLANTIC.chainId,
    nonce: 5n,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: 2_000_000_000n,
    gasLimit: 150_000n,
    to: ATLANTIC_CONTRACTS.referenceApp,
    value: 0n,
    data: REFERENCE_APP_CALLDATA.runSuccess,
    accessList: [],
    payer: ATLANTIC_CONTRACTS.challengeSponsor,
    payerData: "0x",
    ...overrides,
  };
}

function preflightMockClient(opts: {
  willPayReturn: Hex;
  checkPayment?: readonly [number, bigint, bigint];
  bodyRevert?: boolean;
}): PublicClient {
  const zeroInput = encodeErrorResult({
    abi: REFERENCE_APP_ABI,
    errorName: "ZeroInput",
  });
  return {
    getBlock: async () => ({ number: 34_270_000n, baseFeePerGas: 1_000_000_000n }),
    getChainId: async () => Number(PHAROS_ATLANTIC.chainId),
    getTransactionCount: async () => 5,
    getCode: async ({ address }: { address: Address }) =>
      address.toLowerCase() === ATLANTIC_CONTRACTS.challengeSponsor.toLowerCase()
        ? "0x60806040"
        : "0x",
    getBalance: async () => 20_000_000_000_000_000n,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "lockedBalanceOf") return 410n * 10n ** 18n;
      if (functionName === "withdrawalOf") return [0n, 0n] as const;
      if (functionName === "paused") return false;
      if (functionName === "maxGasPriceOf") return 20_000_000_000n;
      if (functionName === "checkPayment")
        return opts.checkPayment ?? [0, 330_000_000_000_000n, 20_000_000_000_000_000n];
      throw new Error(`Unexpected readContract: ${functionName}`);
    },
    call: async ({ to }: { to: Address }) => {
      if (to.toLowerCase() === ATLANTIC_CONTRACTS.challengeSponsor.toLowerCase()) {
        return { data: opts.willPayReturn };
      }
      if (opts.bodyRevert) {
        throw { shortMessage: "Execution reverted", data: zeroInput };
      }
      return { data: "0x0000000000000000000000000000000000000000000000000000000000000001" };
    },
    estimateGas: async () => 25_000n,
  } as unknown as PublicClient;
}

function attributionMockClient(opts: {
  statusOk: boolean;
  withQuotaLog: boolean;
}): PublicClient {
  const txHash = ("0x" + "bb".repeat(32)) as Hex;
  const logs = opts.withQuotaLog
    ? [
        {
          address: ATLANTIC_CONTRACTS.challengeSponsor,
          topics: encodeEventTopics({
            abi: CHALLENGE_SPONSOR_ABI,
            eventName: "QuotaReserved",
            args: { sender: SENDER, nonce: 5n },
          }) as Hex[],
          data: encodeAbiParameters(
            [{ type: "uint256" }, { type: "uint256" }],
            [330_000_000_000_000n, 19_670_000_000_000_000n],
          ),
          logIndex: "0x0",
        },
      ]
    : [];
  return {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_getTransactionByHash") {
        return {
          hash: txHash,
          type: "0x53",
          from: SENDER,
          to: ATLANTIC_CONTRACTS.referenceApp,
          nonce: "0x5",
          value: "0x0",
          gas: "0x249f0",
          maxFeePerGas: "0x77359400",
          maxPriorityFeePerGas: "0x0",
          input: REFERENCE_APP_CALLDATA.runSuccess,
          blockNumber: "0x20ac6a0",
          blockHash: ("0x" + "11".repeat(32)) as Hex,
          transactionIndex: "0x0",
          payer: ATLANTIC_CONTRACTS.challengeSponsor,
          payerData: "0x",
        };
      }
      if (method === "eth_getTransactionReceipt") {
        return {
          transactionHash: txHash,
          type: "0x53",
          status: opts.statusOk ? "0x1" : "0x0",
          from: SENDER,
          to: ATLANTIC_CONTRACTS.referenceApp,
          blockNumber: "0x20ac6a0",
          blockHash: ("0x" + "11".repeat(32)) as Hex,
          transactionIndex: "0x0",
          gasUsed: "0x85da",
          cumulativeGasUsed: "0x85da",
          effectiveGasPrice: "0x3b9aca00",
          logs,
        };
      }
      if (method === "eth_getBlockByNumber") {
        return { baseFeePerGas: "0x3b9aca00" };
      }
      throw new Error(`Unexpected RPC (mocked): ${method}`);
    },
    getBlock: async () => ({ number: 34_270_000n, baseFeePerGas: 1_000_000_000n }),
    getBalance: async () => {
      throw new Error("archive pruned (mocked)");
    },
    readContract: async () => {
      throw new Error("archive pruned (mocked)");
    },
  } as unknown as PublicClient;
}

export async function runJudgeDemo(): Promise<string[]> {
  const lines: string[] = [];
  const say = (s: string) => {
    lines.push(s);
    console.log(s);
  };
  const TRUE32 =
    "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex;
  const FALSE32 =
    "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex;

  say("pharos-sponsor-guard — JUDGE DEMO (offline, no keys, no RPC)");
  say("");

  // 1. Simulated successful sponsorship
  const ok = await runPreflightGuard({
    client: preflightMockClient({ willPayReturn: TRUE32 }),
    tx: baseTx(),
    sender: SENDER,
  });
  say(`[SIMULATED] 1. Sponsored success preflight: verdict=${ok.verdict} (expected ALLOW)`);
  if (ok.verdict !== "ALLOW") throw new Error("judge-demo scenario 1 failed");

  // 2. Simulated sponsor rejection
  const rejected = await runPreflightGuard({
    client: preflightMockClient({
      willPayReturn: FALSE32,
      checkPayment: [
        CHALLENGE_DECISION_NAMES.indexOf("InsufficientBudget"),
        0n,
        0n,
      ],
    }),
    tx: baseTx(),
    sender: SENDER,
  });
  const rejCheck = rejected.checks.find((c) => c.id === "payer_auth");
  say(`[SIMULATED] 2. Sponsor rejection preflight: verdict=${rejected.verdict}, payer_auth="${rejCheck?.summary}"`);
  if (rejected.verdict !== "BLOCK") throw new Error("judge-demo scenario 2 failed");

  // 3. Simulated application-level revert (revert-drain guard)
  const reverting = await runPreflightGuard({
    client: preflightMockClient({ willPayReturn: TRUE32, bodyRevert: true }),
    tx: baseTx({ data: REFERENCE_APP_CALLDATA.runRevert }),
    sender: SENDER,
  });
  const bodyCheck = reverting.checks.find((c) => c.id === "body_simulation");
  say(`[SIMULATED] 3. App-revert preflight: verdict=${reverting.verdict}, body="${bodyCheck?.summary.slice(0, 80)}…"`);
  if (reverting.verdict !== "BLOCK" || !bodyCheck?.summary.includes("REVERT-DRAIN RISK")) {
    throw new Error("judge-demo scenario 3 failed");
  }

  // 4a. Simulated attribution: sponsor-billed app revert (QuotaReserved log present)
  const fee = 34_266n * 1_000_000_000n;
  const revertAttr = await attributeTransactionFee(
    attributionMockClient({ statusOk: false, withQuotaLog: true }),
    ("0x" + "bb".repeat(32)) as Hex,
    ATLANTIC_CONTRACTS.sponsorRegistry,
    {
      senderBalanceBeforeWei: 20_000_000_000_000_000n,
      senderBalanceAfterWei: 20_000_000_000_000_000n,
      quotaBeforeWei: 20_000_000_000_000_000n,
      quotaAfterWei: 19_670_000_000_000_000n,
    },
  );
  say(`[SIMULATED] 4a. Attribution (approved+reverted): classification=${revertAttr.classification}, feeBearer=${revertAttr.feeBearer}, senderDelta=${formatEther(revertAttr.senderOrdinaryDeltaWei ?? 0n)} PROS (expected SPONSORED_APP_REVERT / SPONSOR_VAULT / 0)`);
  if (revertAttr.classification !== "SPONSORED_APP_REVERT") throw new Error("judge-demo scenario 4a failed");

  // 4b. Simulated attribution: sender-paid decline + quota protection (quota unchanged)
  const declineAttr = await attributeTransactionFee(
    attributionMockClient({ statusOk: false, withQuotaLog: false }),
    ("0x" + "bb".repeat(32)) as Hex,
    ATLANTIC_CONTRACTS.sponsorRegistry,
    {
      senderBalanceBeforeWei: 20_000_000_000_000_000n,
      senderBalanceAfterWei: 20_000_000_000_000_000n - fee,
      quotaBeforeWei: 20_000_000_000_000_000n,
      quotaAfterWei: 20_000_000_000_000_000n,
    },
  );
  say(`[SIMULATED] 4b. Attribution (declined): classification=${declineAttr.classification}, feeBearer=${declineAttr.feeBearer}, quotaBefore=${formatEther(declineAttr.quotaBeforeWei ?? 0n)} PROS, quotaAfter=${formatEther(declineAttr.quotaAfterWei ?? 0n)} PROS (expected SPONSOR_DECLINED_SENDER_PAID / SENDER_ORDINARY_BALANCE / unchanged)`);
  if (
    declineAttr.classification !== "SPONSOR_DECLINED_SENDER_PAID" ||
    declineAttr.quotaBeforeWei !== declineAttr.quotaAfterWei
  ) {
    throw new Error("judge-demo scenario 4b failed");
  }

  // 5. Historical evidence (not generated by this demo)
  say(`[HISTORICAL] 5. Account B control (v1.1.0 live proof, Atlantic): ${HISTORICAL_B_CONTROL}`);
  say(`[HISTORICAL]    Explorer: https://atlantic.pharosscan.xyz/tx/${HISTORICAL_B_CONTROL} — see SUBMISSION_PROOF.md`);
  say("");
  say("Judge demo complete: all simulated scenarios passed. No transactions were broadcast.");
  return lines;
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]!).href;
if (isMain) {
  runJudgeDemo().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
