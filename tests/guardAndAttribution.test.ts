import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { guardSponsoredRequest } from "../examples/guard-relayer.js";
import { runJudgeDemo } from "../examples/judge-demo.js";
import {
  formatReplayRowLine,
  HISTORICAL_REPLAY_CASES,
  replayProof,
} from "../examples/replay-proof.js";
import { assertLiveConfirmation } from "../src/cli.js";
import {
  ChallengeSponsorAdapter,
  attributeTransactionFee,
  type SponsorAdapter,
} from "../src/diagnostics/feeAttribution.js";
import { guardedSend } from "../src/guard/guardedSend.js";
import { extractRevertReason, runPreflightGuard } from "../src/guard/preflight.js";
import { formatPoolSnapshotText, snapshotSponsorPools } from "../src/monitor/poolMonitor.js";
import { CHALLENGE_SPONSOR_ABI, REFERENCE_APP_ABI } from "../src/protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
} from "../src/protocol/constants.js";
import type { SponsoredTxUnsigned } from "../src/protocol/tx0x53.js";
import { scanWorkspaceForSecrets } from "../src/security/secretScan.js";
import {
  PendingNonceManager,
  resolvePendingNonce,
  waitForRawReceipt,
} from "../src/rpc/client.js";
import { createFixtureClient } from "../src/verify/evidence.js";
import { loadChainEvidenceFixture } from "../src/verify/historical.js";
import { runBoundaryVerification } from "../src/verify/runner.js";

const SENDER: Address = "0x1111111111111111111111111111111111111111";
const TX_HASH_LIKE: Hex = ("0x" + "ef".repeat(32)) as Hex;
const PAYER: Address = ATLANTIC_CONTRACTS.challengeSponsor;
const TARGET: Address = ATLANTIC_CONTRACTS.referenceApp;

function makeBaseTx(overrides: Partial<SponsoredTxUnsigned> = {}): SponsoredTxUnsigned {
  return {
    chainId: PHAROS_ATLANTIC.chainId,
    nonce: 5n,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: 2_000_000_000n,
    gasLimit: 150_000n,
    to: TARGET,
    value: 0n,
    data: REFERENCE_APP_CALLDATA.runSuccess,
    accessList: [],
    payer: PAYER,
    payerData: "0x",
    ...overrides,
  };
}

function createMockClient(overrides: {
  baseFeePerGas?: bigint;
  senderNonce?: number;
  senderBalance?: bigint;
  lockedBalance?: bigint;
  withdrawal?: readonly [bigint, bigint];
  paused?: boolean;
  maxGasPrice?: bigint;
  willPayReturn?: Hex;
  checkPayment?: readonly [number, bigint, bigint];
  bodyRevert?: boolean;
  estimatedGas?: bigint;
} = {}): PublicClient {
  const {
    baseFeePerGas = 1_000_000_000n,
    senderNonce = 5,
    senderBalance = 20_000_000_000_000_000n,
    lockedBalance = 410n * 10n ** 18n,
    withdrawal = [0n, 0n] as const,
    paused = false,
    maxGasPrice = 20_000_000_000n,
    willPayReturn = "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
    checkPayment = [0, 300_000_000_000_000n, 20_000_000_000_000_000n] as const,
    bodyRevert = false,
    estimatedGas = 25_000n,
  } = overrides;

  return {
    getBlock: vi.fn(async () => ({ number: 34_260_000n, baseFeePerGas })),
    getChainId: vi.fn(async () => Number(PHAROS_ATLANTIC.chainId)),
    getTransactionCount: vi.fn(async () => senderNonce),
    getCode: vi.fn(async ({ address }: { address: Address }) =>
      address.toLowerCase() === PAYER.toLowerCase() ? "0x60806040" : "0x",
    ),
    getBalance: vi.fn(async () => senderBalance),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case "lockedBalanceOf":
          return lockedBalance;
        case "withdrawalOf":
          return withdrawal;
        case "paused":
          return paused;
        case "maxGasPriceOf":
          return maxGasPrice;
        case "checkPayment":
          return checkPayment;
        case "cfg":
          return ATLANTIC_CONTRACTS.chainConfig;
        case "owner":
          return "0x281bB93bCC7D529d792aC557F4FE3f36813F2dD7";
        default:
          throw new Error(`Unexpected readContract: ${functionName}`);
      }
    }),
    call: vi.fn(async ({ to }: { to: Address }) => {
      if (to.toLowerCase() === PAYER.toLowerCase()) {
        return { data: willPayReturn };
      }
      if (bodyRevert) {
        throw new Error("execution reverted: ZeroInput()");
      }
      return { data: "0x0000000000000000000000000000000000000000000000000000000000000001" };
    }),
    estimateGas: vi.fn(async () => estimatedGas),
  } as unknown as PublicClient;
}

describe("6-Stage Preflight Guard", () => {
  it("returns ALLOW for a valid ChallengeSponsor + ReferenceApp.run(1) transaction", async () => {
    const client = createMockClient();
    const report = await runPreflightGuard({
      client,
      tx: makeBaseTx(),
      sender: SENDER,
    });

    expect(report.verdict).toBe("ALLOW");
    expect(report.payerKind).toBe("CONTRACT");
    expect(report.checks.every((c) => c.severity === "PASS")).toBe(true);
  });

  it("blocks on REVERT-DRAIN RISK when target reverts even though willPay approves", async () => {
    const client = createMockClient({ bodyRevert: true });
    const report = await runPreflightGuard({
      client,
      tx: makeBaseTx({ data: REFERENCE_APP_CALLDATA.runRevert }),
      sender: SENDER,
    });

    expect(report.verdict).toBe("BLOCK");
    const payerCheck = report.checks.find((c) => c.id === "payer_auth");
    const bodyCheck = report.checks.find((c) => c.id === "body_simulation");
    expect(payerCheck?.severity).toBe("PASS");
    expect(bodyCheck?.severity).toBe("FAIL");
    expect(bodyCheck?.summary).toContain("REVERT-DRAIN RISK");
  });

  it("decodes custom Solidity revert errors like ZeroInput() instead of unknown reason", () => {
    const zeroInputData = encodeErrorResult({
      abi: REFERENCE_APP_ABI,
      errorName: "ZeroInput",
    });
    const decoded = extractRevertReason({
      shortMessage: "Execution reverted for an unknown reason.",
      data: zeroInputData,
    });
    expect(decoded).toBe("ZeroInput()");
  });

  it("enriches declined willPay with ChallengeSponsor checkPayment Decision reason", async () => {
    const client = createMockClient({
      willPayReturn:
        "0x0000000000000000000000000000000000000000000000000000000000000000",
      checkPayment: [6, 0n, 20_000_000_000_000_000n], // Decision.NonZeroValue
    });
    const report = await runPreflightGuard({
      client,
      tx: makeBaseTx({ value: 1n }),
      sender: SENDER,
    });

    expect(report.verdict).toBe("BLOCK");
    const payerCheck = report.checks.find((c) => c.id === "payer_auth");
    expect(payerCheck?.severity).toBe("FAIL");
    expect(payerCheck?.summary).toContain("NonZeroValue");
  });

  it("blocks when tx.maxFeePerGas exceeds SponsorRegistry maxGasPriceOf cap or pending withdrawal exists", async () => {
    const client = createMockClient({
      maxGasPrice: 20_000_000_000n,
      withdrawal: [5n * 10n ** 18n, 34_300_000n],
    });
    const report = await runPreflightGuard({
      client,
      tx: makeBaseTx({ maxFeePerGas: 25_000_000_000n }),
      sender: SENDER,
    });

    expect(report.verdict).toBe("BLOCK");
    const vaultCheck = report.checks.find((c) => c.id === "vault_eligibility");
    expect(vaultCheck?.severity).toBe("FAIL");
    expect(vaultCheck?.summary).toContain("pending withdrawal");
    expect(vaultCheck?.summary).toContain("maxGasPriceOf");
  });

  it("blocks when lockedBalance is below SponsorRegistry water level and warns when registry reads fail", async () => {
    const belowFloorClient = createMockClient({
      lockedBalance: 395n * 10n ** 18n,
      maxGasPrice: 20_000_000_000n,
    });
    const belowReport = await runPreflightGuard({
      client: belowFloorClient,
      tx: makeBaseTx(),
      sender: SENDER,
    });
    expect(belowReport.verdict).toBe("BLOCK");
    expect(
      belowReport.checks.find((c) => c.id === "vault_eligibility")?.summary,
    ).toContain("TX_SPONSOR_BELOW_WATER_LEVEL");

    // Failing paused() and maxGasPriceOf() reads must produce WARN, never silent PASS
    const baseClient = createMockClient();
    const flakyRegistryClient = {
      ...baseClient,
      readContract: vi.fn(async (args: { functionName: string }) => {
        if (args.functionName === "paused" || args.functionName === "maxGasPriceOf") {
          throw new Error("RPC timeout");
        }
        return (baseClient.readContract as ReturnType<typeof vi.fn>)(args);
      }),
    } as unknown as PublicClient;

    const warnReport = await runPreflightGuard({
      client: flakyRegistryClient,
      tx: makeBaseTx(),
      sender: SENDER,
    });
    expect(warnReport.verdict).toBe("WARN");
    const vaultCheck = warnReport.checks.find((c) => c.id === "vault_eligibility");
    expect(vaultCheck?.severity).toBe("WARN");
    expect(vaultCheck?.summary).toContain("paused()");
    expect(vaultCheck?.summary).toContain("maxGasPriceOf");
  });

  it("blocks when maxGasPriceOf is 0 (no cap configured) and fails closed on nonce mismatch", async () => {
    const capZero = await runPreflightGuard({
      client: createMockClient({ maxGasPrice: 0n }),
      tx: makeBaseTx(),
      sender: SENDER,
    });
    expect(capZero.verdict).toBe("BLOCK");
    expect(capZero.checks.find((c) => c.id === "vault_eligibility")?.summary).toContain(
      "maxGasPriceOf",
    );
    expect(capZero.checks.find((c) => c.id === "vault_eligibility")?.summary).toContain("is 0");

    const nonceDrift = await runPreflightGuard({
      client: createMockClient({ senderNonce: 9 }),
      tx: makeBaseTx(),
      sender: SENDER,
    });
    expect(nonceDrift.verdict).toBe("BLOCK");
    const senderCheck = nonceDrift.checks.find((c) => c.id === "sender_state");
    expect(senderCheck?.severity).toBe("FAIL");
    expect(senderCheck?.summary).toContain("nonce mismatch");
  });
});

describe("Fee Attribution & Settlement Reconciler", () => {
  const TX_HASH: Hex =
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

  function makeRpcMock(params: {
    txType: Hex;
    status: Hex;
    gasUsed: bigint;
    effectiveGasPrice: bigint;
    logs?: Array<{ address: Address; topics: Hex[]; data: Hex; logIndex: Hex }>;
    senderPrev?: bigint;
    senderCurr?: bigint;
    vaultPrev?: bigint;
    vaultCurr?: bigint;
    receiptNull?: boolean;
  }): PublicClient {
    return {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_getTransactionByHash") {
          return {
            hash: TX_HASH,
            type: params.txType,
            from: SENDER,
            to: TARGET,
            nonce: "0x5",
            value: "0x0",
            gas: "0x249f0",
            input: REFERENCE_APP_CALLDATA.runSuccess,
            blockNumber: "0x20ac500",
            blockHash: "0x" + "11".repeat(32),
            transactionIndex: "0x0",
            payer: params.txType === "0x53" ? PAYER : undefined,
          };
        }
        if (method === "eth_getTransactionReceipt") {
          if (params.receiptNull) return null;
          return {
            transactionHash: TX_HASH,
            type: params.txType,
            status: params.status,
            from: SENDER,
            to: TARGET,
            blockNumber: "0x20ac500",
            blockHash: "0x" + "11".repeat(32),
            transactionIndex: "0x0",
            gasUsed: `0x${params.gasUsed.toString(16)}`,
            cumulativeGasUsed: `0x${params.gasUsed.toString(16)}`,
            effectiveGasPrice: `0x${params.effectiveGasPrice.toString(16)}`,
            logs: params.logs ?? [],
          };
        }
        if (method === "eth_getBlockByNumber") {
          return {
            number: "0x20ac500",
            hash: "0x" + "11".repeat(32),
            transactions: [
              {
                hash: TX_HASH,
                type: params.txType,
                from: SENDER,
                to: TARGET,
                payer: params.txType === "0x53" ? PAYER : undefined,
              },
            ],
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }),
      getBlock: vi.fn(async () => ({
        number: 0x20ac500n,
        baseFeePerGas: 1_000_000_000n,
      })),
      getBalance: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => {
        if (params.senderPrev === undefined || params.senderCurr === undefined) {
          throw new Error("pruned historical state");
        }
        return blockNumber === 0x20ac500n ? params.senderCurr : params.senderPrev;
      }),
      readContract: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => {
        if (params.vaultPrev === undefined || params.vaultCurr === undefined) {
          throw new Error("pruned historical state");
        }
        return blockNumber === 0x20ac500n ? params.vaultCurr : params.vaultPrev;
      }),
    } as unknown as PublicClient;
  }

  it("classifies reverted 0x53 tx with QuotaReserved log as SPONSORED_APP_REVERT (sponsor vault pays)", async () => {
    const gasUsed = 60_000n;
    const price = 1_000_000_000n;
    const topics = encodeEventTopics({
      abi: CHALLENGE_SPONSOR_ABI,
      eventName: "QuotaReserved",
      args: { sender: SENDER, nonce: 5n },
    }) as Hex[];
    const data = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [150_000_000_000_000n, 19_850_000_000_000_000n],
    );

    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed,
      effectiveGasPrice: price,
      logs: [{ address: PAYER, topics, data, logIndex: "0x0" }],
    });

    const result = await attributeTransactionFee(
      client,
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      {
        senderBalanceBeforeWei: 20_000_000_000_000_000n,
        senderBalanceAfterWei: 20_000_000_000_000_000n,
        quotaBeforeWei: 20_000_000_000_000_000n,
        quotaAfterWei: 19_850_000_000_000_000n,
      },
    );

    expect(result.classification).toBe("SPONSORED_APP_REVERT");
    expect(result.feeBearer).toBe("SPONSOR_VAULT");
    expect(result.sponsorApproved).toBe(true);
    expect(result.quotaReservedWei).toBe(150_000_000_000_000n);
    expect(result.senderOrdinaryDeltaWei).toBe(0n);
  });

  it("classifies declined 0x53 tx (status=0, no log, sender paid gas) as SPONSOR_DECLINED_SENDER_PAID", async () => {
    const gasUsed = 42_000n;
    const price = 1_000_000_000n;
    const fee = gasUsed * price;

    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed,
      effectiveGasPrice: price,
      logs: [],
    });

    const result = await attributeTransactionFee(
      client,
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      {
        senderBalanceBeforeWei: 20_000_000_000_000_000n,
        senderBalanceAfterWei: 20_000_000_000_000_000n - fee,
        quotaBeforeWei: 0n,
        quotaAfterWei: 0n,
      },
    );

    expect(result.classification).toBe("SPONSOR_DECLINED_SENDER_PAID");
    expect(result.feeBearer).toBe("SENDER_ORDINARY_BALANCE");
    expect(result.sponsorApproved).toBe(false);
    expect(result.senderOrdinaryDeltaWei).toBe(-fee);
  });

  it("classifies standard type-2 tx as SELF_PAID_DIRECT", async () => {
    const gasUsed = 35_000n;
    const price = 1_000_000_000n;
    const fee = gasUsed * price;

    const client = makeRpcMock({
      txType: "0x2",
      status: "0x1",
      gasUsed,
      effectiveGasPrice: price,
      senderPrev: 20_000_000_000_000_000n,
      senderCurr: 20_000_000_000_000_000n - fee,
    });

    const result = await attributeTransactionFee(client, TX_HASH);
    expect(result.classification).toBe("SELF_PAID_DIRECT");
    expect(result.feeBearer).toBe("SENDER_ORDINARY_BALANCE");
    expect(result.senderOrdinaryDeltaWei).toBe(-fee);
  });

  it("returns SPONSORED_UNRESOLVED instead of guessing when historical state is pruned and no logs/snapshots exist", async () => {
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 28_980n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
    });

    const result = await attributeTransactionFee(client, TX_HASH);
    expect(result.classification).toBe("SPONSORED_UNRESOLVED");
    expect(result.feeBearer).toBe("UNRESOLVED");
    expect(result.sponsorApproved).toBeNull();
  });

  it("uses unchanged vault balance (delta == 0) to detect SPONSOR_DECLINED_SENDER_PAID when sender history is pruned", async () => {
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 28_980n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
      vaultPrev: 410n * 10n ** 18n,
      vaultCurr: 410n * 10n ** 18n,
    });

    const result = await attributeTransactionFee(client, TX_HASH);
    expect(result.classification).toBe("SPONSOR_DECLINED_SENDER_PAID");
    expect(result.feeBearer).toBe("SENDER_ORDINARY_BALANCE");
    expect(result.sponsorApproved).toBe(false);
    expect(result.sponsorDecisionSource).toBe("vault_balance_unchanged");
  });

  it("uses debug_traceTransaction sponsorWillPay frame as primary exact source when RPC supports tracing", async () => {
    const baseClient = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 28_980n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
    });
    const origReq = baseClient.request as ReturnType<typeof vi.fn>;
    const tracingClient = {
      ...baseClient,
      request: vi.fn(async (args: { method: string }) => {
        if (args.method === "debug_traceTransaction") {
          return {
            sponsorWillPay: {
              to: PAYER,
              input: "0x1e0cf3790000",
              output:
                "0x0000000000000000000000000000000000000000000000000000000000000000",
            },
          };
        }
        return origReq(args);
      }),
    } as unknown as PublicClient;

    const result = await attributeTransactionFee(tracingClient, TX_HASH);
    expect(result.classification).toBe("SPONSOR_DECLINED_SENDER_PAID");
    expect(result.feeBearer).toBe("SENDER_ORDINARY_BALANCE");
    expect(result.sponsorApproved).toBe(false);
    expect(result.sponsorDecisionSource).toBe("debug_trace");
  });

  it("returns SPONSORED_UNRESOLVED on contradictory snapshot deltas (quota decreased but sender paid full fee)", async () => {
    const gasUsed = 42_000n;
    const fee = gasUsed * 1_000_000_000n;
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
    });
    const result = await attributeTransactionFee(client, TX_HASH, ATLANTIC_CONTRACTS.sponsorRegistry, {
      senderBalanceBeforeWei: 20_000_000_000_000_000n,
      senderBalanceAfterWei: 20_000_000_000_000_000n - fee,
      quotaBeforeWei: 20_000_000_000_000_000n,
      quotaAfterWei: 19_850_000_000_000_000n,
    });
    expect(result.classification).toBe("SPONSORED_UNRESOLVED");
    expect(result.sponsorApproved).toBeNull();
    expect(result.sponsorDecisionSource).toBe("unresolved");
    expect(result.reconciliationNotes.some((n) => n.includes("Contradictory evidence"))).toBe(true);
  });

  it("returns SPONSORED_UNRESOLVED when sender paid zero but vault balance is unchanged (contradiction)", async () => {
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 28_980n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
      vaultPrev: 410n * 10n ** 18n,
      vaultCurr: 410n * 10n ** 18n,
    });
    const result = await attributeTransactionFee(client, TX_HASH, ATLANTIC_CONTRACTS.sponsorRegistry, {
      senderBalanceBeforeWei: 20_000_000_000_000_000n,
      senderBalanceAfterWei: 20_000_000_000_000_000n,
    });
    expect(result.classification).toBe("SPONSORED_UNRESOLVED");
    expect(result.sponsorApproved).toBeNull();
  });

  it("classifies a known-but-unmined tx as PENDING_NOT_INCLUDED (not rejected)", async () => {
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 28_980n,
      effectiveGasPrice: 1_000_000_000n,
      receiptNull: true,
    });
    const result = await attributeTransactionFee(client, TX_HASH);
    expect(result.classification).toBe("PENDING_NOT_INCLUDED");
    expect(result.status).toBe("pending");
    expect(result.sponsorApproved).toBeNull();
    expect(result.feeBearer).toBe("NONE");
  });

  it("same-block aggregate vault debit does not override a QuotaReserved log (two sponsored txs in one block)", async () => {
    const gasUsed = 34_266n;
    const price = 1_000_000_000n;
    const fee = gasUsed * price;
    const topics = encodeEventTopics({
      abi: CHALLENGE_SPONSOR_ABI,
      eventName: "QuotaReserved",
      args: { sender: SENDER, nonce: 5n },
    }) as Hex[];
    const data = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [330_000_000_000_000n, 19_670_000_000_000_000n],
    );
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed,
      effectiveGasPrice: price,
      logs: [{ address: PAYER, topics, data, logIndex: "0x0" }],
      vaultPrev: 410n * 10n ** 18n,
      vaultCurr: 410n * 10n ** 18n - 2n * fee,
    });
    const result = await attributeTransactionFee(
      client,
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      {
        senderBalanceBeforeWei: 20_000_000_000_000_000n,
        senderBalanceAfterWei: 20_000_000_000_000_000n,
        quotaBeforeWei: 20_000_000_000_000_000n,
        quotaAfterWei: 19_670_000_000_000_000n,
      },
    );
    expect(result.classification).toBe("SPONSORED_APP_REVERT");
    expect(result.payerVaultDeltaWei).toBe(-2n * fee);
    expect(result.reconciliationNotes.some((n) => n.includes("aggregate"))).toBe(true);
  });

  it("same-block two sender-paid declines: sender delta -2*fee with unchanged quota still classifies as declined", async () => {
    const gasUsed = 28_980n;
    const price = 1_000_000_000n;
    const fee = gasUsed * price;
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed,
      effectiveGasPrice: price,
      logs: [],
    });
    const result = await attributeTransactionFee(
      client,
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      {
        senderBalanceBeforeWei: 20_000_000_000_000_000n,
        senderBalanceAfterWei: 20_000_000_000_000_000n - 2n * fee,
        quotaBeforeWei: 20_000_000_000_000_000n,
        quotaAfterWei: 20_000_000_000_000_000n,
      },
    );
    expect(result.classification).toBe("SPONSOR_DECLINED_SENDER_PAID");
    expect(result.feeBearer).toBe("SENDER_ORDINARY_BALANCE");
  });

  it("same-block mixed: vault moved for another tx but this sender paid exactly this fee -> declined (block aggregates are not conclusive)", async () => {
    const gasUsed = 28_980n;
    const price = 1_000_000_000n;
    const fee = gasUsed * price;
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed,
      effectiveGasPrice: price,
      logs: [],
      vaultPrev: 410n * 10n ** 18n,
      vaultCurr: 410n * 10n ** 18n - fee,
    });
    const result = await attributeTransactionFee(
      client,
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      {
        senderBalanceBeforeWei: 20_000_000_000_000_000n,
        senderBalanceAfterWei: 20_000_000_000_000_000n - fee,
      },
    );
    expect(result.classification).toBe("SPONSOR_DECLINED_SENDER_PAID");
    expect(result.sponsorDecisionSource).toBe("sender_balance_delta");
    expect(result.payerVaultDeltaWei).toBe(-fee);
  });

  it("custom adapter decodeSponsorEvents override drives approval + quotaReservedWei", async () => {
    class AlwaysApproveAdapter extends ChallengeSponsorAdapter {
      override decodeSponsorEvents() {
        return { hasApprovalLog: true, quotaReservedWei: 123n };
      }
    }
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 34_233n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
    });
    const result = await attributeTransactionFee(
      client,
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      undefined,
      { adapter: new AlwaysApproveAdapter() },
    );
    expect(result.classification).toBe("SPONSORED_APP_REVERT");
    expect(result.sponsorDecisionSource).toBe("payer_approval_log");
    expect(result.quotaReservedWei).toBe(123n);
  });

  it("custom adapter identifyApproval override can force UNRESOLVED despite a real log", async () => {
    class AlwaysUnresolvedAdapter extends ChallengeSponsorAdapter {
      override identifyApproval() {
        return { approved: null, source: "unresolved" as const, contradictory: false };
      }
    }
    const topics = encodeEventTopics({
      abi: CHALLENGE_SPONSOR_ABI,
      eventName: "QuotaReserved",
      args: { sender: SENDER, nonce: 5n },
    }) as Hex[];
    const data = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [330_000_000_000_000n, 19_670_000_000_000_000n],
    );
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 34_233n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [{ address: PAYER, topics, data, logIndex: "0x0" }],
    });
    const result = await attributeTransactionFee(
      client,
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      undefined,
      { adapter: new AlwaysUnresolvedAdapter() },
    );
    expect(result.classification).toBe("SPONSORED_UNRESOLVED");
    expect(result.feeBearer).toBe("UNRESOLVED");
  });

  it("explicit adapter getQuotaSnapshot is used when no pre/post snapshot is supplied", async () => {
    let calls = 0;
    class SnapshotAdapter extends ChallengeSponsorAdapter {
      override async getQuotaSnapshot() {
        calls++;
        return {
          quotaBeforeWei: 20_000_000_000_000_000n,
          quotaAfterWei: 19_670_000_000_000_000n,
        };
      }
    }
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 34_233n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
    });
    const result = await attributeTransactionFee(
      client,
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      undefined,
      { adapter: new SnapshotAdapter() },
    );
    expect(calls).toBe(1);
    expect(result.quotaBeforeWei).toBe(20_000_000_000_000_000n);
    expect(result.quotaAfterWei).toBe(19_670_000_000_000_000n);
    expect(result.classification).toBe("SPONSORED_APP_REVERT");
  });

  it("ChallengeSponsorAdapter supportsPayer and identifyFeePayer mappings", () => {
    const adapter: SponsorAdapter = new ChallengeSponsorAdapter();
    expect(adapter.supportsPayer(PAYER)).toBe(true);
    expect(adapter.supportsPayer(SENDER)).toBe(false);
    expect(adapter.identifyFeePayer("SPONSORED_SUCCESS")).toBe("SPONSOR_VAULT");
    expect(adapter.identifyFeePayer("SPONSORED_APP_REVERT")).toBe("SPONSOR_VAULT");
    expect(adapter.identifyFeePayer("SPONSOR_DECLINED_SENDER_PAID")).toBe("SENDER_ORDINARY_BALANCE");
    expect(adapter.identifyFeePayer("SPONSORED_UNRESOLVED")).toBe("UNRESOLVED");
  });

  it("evidenceState is 'contradictory' when quota and sender deltas conflict", async () => {
    const fee = 42_000n * 1_000_000_000n;
    const client = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 42_000n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
    });
    const result = await attributeTransactionFee(client, TX_HASH, ATLANTIC_CONTRACTS.sponsorRegistry, {
      senderBalanceBeforeWei: 20_000_000_000_000_000n,
      senderBalanceAfterWei: 20_000_000_000_000_000n - fee,
      quotaBeforeWei: 20_000_000_000_000_000n,
      quotaAfterWei: 19_850_000_000_000_000n,
    });
    expect(result.classification).toBe("SPONSORED_UNRESOLVED");
    expect(result.evidenceState).toBe("contradictory");
  });

  it("evidenceState is 'missing' when no decisive evidence exists and 'confirmed' on a decided decline", async () => {
    const missingClient = makeRpcMock({
      txType: "0x53",
      status: "0x0",
      gasUsed: 28_980n,
      effectiveGasPrice: 1_000_000_000n,
      logs: [],
    });
    const missing = await attributeTransactionFee(missingClient, TX_HASH);
    expect(missing.classification).toBe("SPONSORED_UNRESOLVED");
    expect(missing.evidenceState).toBe("missing");

    const fee = 28_980n * 1_000_000_000n;
    const decided = await attributeTransactionFee(missingClient, TX_HASH, ATLANTIC_CONTRACTS.sponsorRegistry, {
      senderBalanceBeforeWei: 20_000_000_000_000_000n,
      senderBalanceAfterWei: 20_000_000_000_000_000n - fee,
    });
    expect(decided.classification).toBe("SPONSOR_DECLINED_SENDER_PAID");
    expect(decided.evidenceState).toBe("confirmed");
  });
});

describe("Sponsor Pool Monitor", () => {
  it("flags WARNING when margin above water level is tight, CRITICAL below floor or on pending withdrawal, and HEALTHY with ample margin", async () => {
    // 410 PROS at 20 gwei cap => 400 PROS water level, +10 PROS margin (<= 25 PROS default warn margin)
    const tightClient = createMockClient({ lockedBalance: 410n * 10n ** 18n });
    const [tight] = await snapshotSponsorPools({
      client: tightClient,
      sponsors: [{ address: PAYER, label: "ChallengeSponsor" }],
    });
    expect(tight.health).toBe("WARNING");
    expect(tight.waterLevelWei).toBe(400n * 10n ** 18n);
    expect(tight.marginAboveWaterLevelWei).toBe(10n * 10n ** 18n);
    expect(tight.alerts[0]).toContain("Margin above water level");

    // 999 PROS at 20 gwei cap => +599 PROS margin => HEALTHY
    const healthyClient = createMockClient({ lockedBalance: 999n * 10n ** 18n });
    const [healthy] = await snapshotSponsorPools({
      client: healthyClient,
      sponsors: [{ address: PAYER, label: "TargetedSponsor" }],
    });
    expect(healthy.health).toBe("HEALTHY");
    expect(healthy.alerts).toHaveLength(0);

    // 395 PROS at 20 gwei cap => BELOW 400 PROS water level => CRITICAL + 0 runway
    const belowFloorClient = createMockClient({ lockedBalance: 395n * 10n ** 18n });
    const [belowFloor] = await snapshotSponsorPools({
      client: belowFloorClient,
      sponsors: [{ address: PAYER, label: "LowSponsor" }],
    });
    expect(belowFloor.health).toBe("CRITICAL");
    expect(belowFloor.estimatedTxRunway).toBe(0n);
    expect(belowFloor.alerts[0]).toContain("TX_SPONSOR_BELOW_WATER_LEVEL");

    const exitingClient = createMockClient({
      lockedBalance: 999n * 10n ** 18n,
      withdrawal: [10n * 10n ** 18n, 34_300_000n],
    });
    const [critical] = await snapshotSponsorPools({
      client: exitingClient,
      sponsors: [{ address: PAYER, label: "ChallengeSponsor" }],
    });
    expect(critical.health).toBe("CRITICAL");
    expect(critical.alerts[0]).toContain("Pending withdrawal");

    // Failing paused() / maxGasPriceOf() in poolMonitor must produce WARNING, never silent HEALTHY
    const baseClient = createMockClient({ lockedBalance: 999n * 10n ** 18n });
    const flakyPoolClient = {
      ...baseClient,
      readContract: vi.fn(async (args: { functionName: string }) => {
        if (args.functionName === "paused" || args.functionName === "maxGasPriceOf") {
          throw new Error("RPC timeout");
        }
        return (baseClient.readContract as ReturnType<typeof vi.fn>)(args);
      }),
    } as unknown as PublicClient;

    const [flakySnap] = await snapshotSponsorPools({
      client: flakyPoolClient,
      sponsors: [{ address: PAYER, label: "FlakySponsor" }],
    });
    expect(flakySnap.health).toBe("WARNING");
    expect(flakySnap.registryPaused).toBeNull();
    expect(flakySnap.alerts.some((a) => a.includes("paused()"))).toBe(true);
    expect(flakySnap.alerts.some((a) => a.includes("maxGasPriceOf"))).toBe(true);

    // lockedBalanceOf/withdrawalOf read failures degrade to CRITICAL for that
    // sponsor instead of throwing and aborting the whole snapshot (L6)
    const flakyBalanceClient = {
      ...baseClient,
      readContract: vi.fn(async (args: { functionName: string }) => {
        if (args.functionName === "lockedBalanceOf") throw new Error("RPC timeout");
        return (baseClient.readContract as ReturnType<typeof vi.fn>)(args);
      }),
    } as unknown as PublicClient;
    const [flakyBalanceSnap] = await snapshotSponsorPools({
      client: flakyBalanceClient,
      sponsors: [{ address: PAYER, label: "FlakyBalanceSponsor" }],
    });
    expect(flakyBalanceSnap.health).toBe("CRITICAL");
    expect(flakyBalanceSnap.lockedBalanceWei).toBe(0n);
    expect(flakyBalanceSnap.alerts.some((a) => a.includes("lockedBalanceOf"))).toBe(true);
  });
});

describe("Workspace Secret Scanner", () => {
  it("passes clean workspaces, flags leaked .env keys, and fails on standalone 64-hex literals outside allowlist (incl. docs)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pharos-scan-"));
    try {
      const dummyKey = "0x" + "ab".repeat(32);
      await writeFile(join(dir, ".env"), `PRIVATE_KEY_A=${dummyKey}\n`);
      await writeFile(join(dir, "README.md"), "# Safe docs\n");

      const clean = await scanWorkspaceForSecrets(dir);
      expect(clean.passed).toBe(true);
      expect(clean.findings).toHaveLength(0);
      expect(clean.warnings).toHaveLength(0);
      expect(clean.configuredSecretsLoaded).toBe(true);

      // Explorer tx links in README.md are safe; raw standalone 64-hex literals in README.md trigger a warning
      await writeFile(
        join(dir, "README.md"),
        `Explorer: https://atlantic.pharosscan.xyz/tx/0x${"ef".repeat(32)}\n`,
      );
      const safeReadme = await scanWorkspaceForSecrets(dir);
      expect(safeReadme.warnings).toHaveLength(0);

      // M3 fix: unexplained 32-byte hex in DOCS is now a blocking finding, not a warning
      await writeFile(
        join(dir, "README.md"),
        `oops raw key: 0x${"cd".repeat(32)}\n`,
      );
      const warned = await scanWorkspaceForSecrets(dir);
      expect(warned.passed).toBe(false);
      expect(warned.warnings).toHaveLength(0);
      expect(warned.findings.some((f) => f.file === "README.md")).toBe(true);

      await writeFile(join(dir, "leaked.md"), `oops: ${dummyKey}\n`);
      const leaked = await scanWorkspaceForSecrets(dir);
      expect(leaked.passed).toBe(false);
      expect(leaked.findings.some((f) => f.file === "leaked.md")).toBe(true);

      // Unexplained 32-byte hex inside src/ or examples/ MUST fail (not just warn)
      await rm(join(dir, "leaked.md"));
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "bad.ts"),
        `const mystery = "0x${"ef".repeat(32)}";\n`,
      );
      const codeLeak = await scanWorkspaceForSecrets(dir);
      expect(codeLeak.passed).toBe(false);
      expect(codeLeak.findings.some((f) => f.file === "src/bad.ts")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails generic privateKey assignments but exempts dummy repeat-pattern fixtures; reports configuredSecretsLoaded=false without .env", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pharos-scan2-"));
    try {
      const noEnv = await scanWorkspaceForSecrets(dir);
      expect(noEnv.configuredSecretsLoaded).toBe(false);
      expect(noEnv.passed).toBe(true);

      await mkdir(join(dir, "src"), { recursive: true });
      const fixtureHex =
        "0x3fa9c1e57b2048d6f1a9c3e57b2d8046f1a9c3e57b2d8046f1a9c3e57b2d804f";
      await writeFile(
        join(dir, "src", "k.ts"),
        `const privateKey = "${fixtureHex}";\n`,
      );
      const hit = await scanWorkspaceForSecrets(dir);
      expect(hit.passed).toBe(false);
      expect(hit.findings.some((f) => f.file === "src/k.ts")).toBe(true);

      await rm(join(dir, "src", "k.ts"));
      await mkdir(join(dir, "tests"), { recursive: true });
      await writeFile(
        join(dir, "tests", "k.ts"),
        `const privateKey = "0x${"11".repeat(32)}";\n`,
      );
      const dummy = await scanWorkspaceForSecrets(dir);
      expect(dummy.passed).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Relayer Guard & guardedSend", () => {
  it("guardSponsoredRequest rejects when vault_eligibility is WARN (not PASS)", async () => {
    const baseClient = createMockClient();
    const flakyClient = {
      ...baseClient,
      readContract: vi.fn(async (args: { functionName: string }) => {
        if (args.functionName === "paused") throw new Error("RPC timeout");
        return (baseClient.readContract as ReturnType<typeof vi.fn>)(args);
      }),
    } as unknown as PublicClient;

    const res = await guardSponsoredRequest({
      client: flakyClient,
      sender: SENDER,
      to: TARGET,
      data: REFERENCE_APP_CALLDATA.runSuccess,
    });
    expect(res.approved).toBe(false);
    expect(res.reasons?.some((r) => r.startsWith("vault_eligibility:"))).toBe(true);
  });

  it("guardSponsoredRequest blocks WARN verdicts by default and approves them only with allowWarn", async () => {
    // estimatedGas 80k + 65k willPay overhead = 145k < 150k limit, but the +25%
    // recommended limit (181,250) exceeds it -> gas_sizing WARN.
    const warnClient = createMockClient({ estimatedGas: 80_000n });
    const blocked = await guardSponsoredRequest({
      client: warnClient,
      sender: SENDER,
      to: TARGET,
      data: REFERENCE_APP_CALLDATA.runSuccess,
    });
    expect(blocked.report.verdict).toBe("WARN");
    expect(blocked.approved).toBe(false);
    expect(blocked.reasons?.some((r) => r.startsWith("gas_sizing:"))).toBe(true);

    const allowed = await guardSponsoredRequest({
      client: warnClient,
      sender: SENDER,
      to: TARGET,
      data: REFERENCE_APP_CALLDATA.runSuccess,
      allowWarn: true,
    });
    expect(allowed.approved).toBe(true);
  });

  it("guardedSend refuses to broadcast when preflight blocks and broadcasts when ALLOW", async () => {
    const key = ("0x" + "11".repeat(32)) as Hex;
    // Method-aware spy: eth_sendRawTransaction returns a hash; every other
    // method (e.g. payer-aware eth_estimateGas from M4) returns a sane gas hex.
    const sendSpy = vi.fn(async ({ method }: { method: string }) =>
      method === "eth_sendRawTransaction"
        ? ("0x" + "aa".repeat(32)) as Hex
        : "0x5dc0",
    );

    const blockingClient = {
      ...createMockClient({ bodyRevert: true }),
      request: sendSpy,
    } as unknown as PublicClient;

    const blocked = await guardedSend({
      client: blockingClient,
      tx: makeBaseTx({ data: REFERENCE_APP_CALLDATA.runRevert }),
      senderPrivateKey: key,
    });
    expect(blocked.broadcasted).toBe(false);
    expect(sendSpy).not.toHaveBeenCalled();

    const allowingClient = {
      ...createMockClient(),
      request: sendSpy,
    } as unknown as PublicClient;

    const sent = await guardedSend({
      client: allowingClient,
      tx: makeBaseTx(),
      senderPrivateKey: key,
      waitForReceipt: false,
    });
    expect(sent.broadcasted).toBe(true);
    expect(sent.status).toBe("broadcasted");
    expect(sent.txHash).toBe("0x" + "aa".repeat(32));
    expect(
      sendSpy.mock.calls.filter(
        (c) => (c[0] as { method: string }).method === "eth_sendRawTransaction",
      ),
    ).toHaveLength(1);
  });

  it("guardedSend preserves txHash with status=unconfirmed when receipt lookup throws after broadcast", async () => {
    const key = ("0x" + "11".repeat(32)) as Hex;
    const txHash = ("0x" + "dd".repeat(32)) as Hex;
    const flakyReceiptClient = {
      ...createMockClient(),
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_sendRawTransaction") return txHash;
        if (method === "eth_getTransactionReceipt") {
          throw new Error("RPC socket hang up");
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }),
    } as unknown as PublicClient;

    const res = await guardedSend({
      client: flakyReceiptClient,
      tx: makeBaseTx(),
      senderPrivateKey: key,
      waitForReceipt: true,
      receiptTimeoutMs: 300,
    });

    expect(res.broadcasted).toBe(true);
    expect(res.status).toBe("unconfirmed");
    expect(res.txHash).toBe(txHash);
    expect(res.receiptError).toContain("socket hang up");
  });

  it("guardedSend preserves the locally computed txHash when the send call itself errors", async () => {
    const key = ("0x" + "11".repeat(32)) as Hex;
    const sendErrorClient = {
      ...createMockClient(),
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_sendRawTransaction") throw new Error("socket hang up");
        return "0x5dc0";
      }),
    } as unknown as PublicClient;
    const sent = await guardedSend({
      client: sendErrorClient,
      senderPrivateKey: key,
      tx: makeBaseTx(),
      waitForReceipt: false,
    });
    expect(sent.broadcasted).toBe(false);
    expect(sent.status).toBe("unconfirmed");
    expect(sent.broadcastState).toBe("UNKNOWN");
    expect(sent.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(sent.receiptError).toContain("socket hang up");
    expect(sent.receiptError).toContain(sent.txHash!);
  });

  it("waitForRawReceipt keeps polling through transient RPC errors until the receipt appears", async () => {
    const receiptObj = { transactionHash: TX_HASH_LIKE, status: "0x1" };
    let calls = 0;
    const flakyClient = {
      request: vi.fn(async () => {
        calls++;
        if (calls <= 2) throw new Error("socket hang up");
        return receiptObj;
      }),
    } as unknown as PublicClient;
    const receipt = await waitForRawReceipt(flakyClient, TX_HASH_LIKE, 5_000, 5);
    expect(receipt).toBe(receiptObj);
    expect(calls).toBe(3);
  });

  it("waitForRawReceipt rethrows the transport error after timeout when no poll ever succeeded", async () => {
    const downClient = {
      request: vi.fn(async () => {
        throw new Error("RPC down");
      }),
    } as unknown as PublicClient;
    await expect(waitForRawReceipt(downClient, TX_HASH_LIKE, 60, 5)).rejects.toThrow("RPC down");
  });

  it("guardedSend keeps the confirmed receipt when fee attribution fails afterwards", async () => {
    const key = ("0x" + "11".repeat(32)) as Hex;
    const minedReceipt = { transactionHash: TX_HASH_LIKE, status: "0x1", gasUsed: "0x5208" };
    const attributionFailClient = {
      ...createMockClient(),
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_sendRawTransaction") return TX_HASH_LIKE;
        if (method === "eth_getTransactionReceipt") return minedReceipt;
        if (method === "eth_estimateGas") return "0x5dc0";
        throw new Error("archive unavailable");
      }),
    } as unknown as PublicClient;
    const res = await guardedSend({
      client: attributionFailClient,
      senderPrivateKey: key,
      tx: makeBaseTx(),
      waitForReceipt: true,
      receiptTimeoutMs: 1_000,
    });
    expect(res.status).toBe("confirmed");
    expect(res.broadcasted).toBe(true);
    expect(res.receipt).toBe(minedReceipt);
    expect(res.attribution).toBeUndefined();
    expect(res.receiptError).toContain("Attribution failed");
  });
});

describe("Bonus C Concurrency Race Invariant", () => {
  it("counts sponsor-billed revert as an approval and fails when 2 approvals occur or a send fails", async () => {
    const baseClient = createMockClient();
    const tx1Hash = ("0x" + "c1".repeat(32)) as Hex;
    const tx2Hash = ("0x" + "c2".repeat(32)) as Hex;
    const microSponsor: Address = "0x3333333333333333333333333333333333333333";
    let sendCount = 0;

    // Case 1: Both accepted & resolved, Tx1 = SPONSORED_SUCCESS, Tx2 = SPONSORED_APP_REVERT => 2 approvals => FAIL
    const mockTwoApprovals = {
      ...baseClient,
      readContract: vi.fn(async (args: { functionName: string; blockNumber?: bigint }) => {
        if (args.functionName === "remainingBudgetWei") return 20_000_000_000_000_000n;
        if (args.functionName === "lockedBalanceOf" && args.blockNumber === 0x20ac500n) {
          return 410n * 10n ** 18n - 68_500_000_000_000n;
        }
        return (baseClient.readContract as ReturnType<typeof vi.fn>)(args);
      }),
      request: vi.fn(async ({ method, params }: { method: string; params: unknown[] }) => {
        if (method === "eth_sendRawTransaction") {
          sendCount++;
          return sendCount % 2 === 1 ? tx1Hash : tx2Hash;
        }
        const hash = params[0] as Hex;
        const isTx2 = hash === tx2Hash;
        if (method === "eth_getTransactionByHash") {
          return {
            hash,
            type: "0x53",
            from: SENDER,
            to: TARGET,
            nonce: "0x5",
            value: "0x0",
            gas: "0x249f0",
            input: REFERENCE_APP_CALLDATA.runSuccess,
            blockNumber: "0x20ac500",
            blockHash: "0x" + "11".repeat(32),
            transactionIndex: isTx2 ? "0x1" : "0x0",
            payer: microSponsor,
          };
        }
        if (method === "eth_getTransactionReceipt") {
          return {
            transactionHash: hash,
            type: "0x53",
            status: isTx2 ? "0x0" : "0x1",
            from: SENDER,
            to: TARGET,
            blockNumber: "0x20ac500",
            blockHash: "0x" + "11".repeat(32),
            transactionIndex: isTx2 ? "0x1" : "0x0",
            gasUsed: "0x85da",
            cumulativeGasUsed: "0x85da",
            effectiveGasPrice: "0x3b9aca00",
            logs: isTx2
              ? [
                  {
                    address: microSponsor,
                    topics: encodeEventTopics({
                      abi: CHALLENGE_SPONSOR_ABI,
                      eventName: "QuotaReserved",
                      args: { sender: SENDER, nonce: 5n },
                    }) as Hex[],
                    data: encodeAbiParameters(
                      [{ type: "uint256" }, { type: "uint256" }],
                      [330_000_000_000_000n, 19_670_000_000_000_000n],
                    ),
                    logIndex: "0x0" as Hex,
                  },
                ]
              : [],
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }),
      getBalance: vi.fn(async () => 20_000_000_000_000_000n),
    } as unknown as PublicClient;

    const report = await runBoundaryVerification({
      client: mockTwoApprovals,
      rpcUrl: "https://mock-rpc.invalid",
      accountAPrivateKey: ("0x" + "11".repeat(32)) as Hex,
      accountBPrivateKey: ("0x" + "22".repeat(32)) as Hex,
      accountCPrivateKey: ("0x" + "33".repeat(32)) as Hex,
      microPoolSponsor: microSponsor,
      microPoolAccount1Key: ("0x" + "44".repeat(32)) as Hex,
      microPoolAccount2Key: ("0x" + "55".repeat(32)) as Hex,
      dryRun: false,
    });

    const bonusC = report.cases.find((c) => c.id === "C_BONUS_CONCURRENT_MICRO_POOL");
    expect(bonusC).toBeDefined();
    expect(bonusC?.passed).toBe(false);
    expect(bonusC?.notes[0]).toContain("sponsor-approved (success or sponsor-billed revert): 2");
  });
});

describe("Boundary Verification Runner Resilience", () => {
  it("catches B1/B2/B4 RPC broadcast failures, still writes all reports, and reflects failures in SUBMISSION_PROOF.md", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pharos-runner-"));
    try {
      const baseClient = createMockClient();
      const mockClient = {
        ...baseClient,
        readContract: vi.fn(async (args: { functionName: string }) => {
          if (args.functionName === "remainingBudgetWei") {
            return 20_000_000_000_000_000n;
          }
          return (baseClient.readContract as ReturnType<typeof vi.fn>)(args);
        }),
        request: vi.fn(async ({ method }: { method: string }) => {
          if (method === "eth_sendRawTransaction") {
            throw new Error("RPC 429 rate limit exceeded");
          }
          return null;
        }),
      } as unknown as PublicClient;

      const mdPath = join(dir, "report.md");
      const jsonPath = join(dir, "report.json");
      const proofPath = join(dir, "SUBMISSION_PROOF.md");

      const report = await runBoundaryVerification({
        client: mockClient,
        rpcUrl: "https://mock-rpc.invalid",
        accountAPrivateKey: ("0x" + "11".repeat(32)) as Hex,
        accountBPrivateKey: ("0x" + "22".repeat(32)) as Hex,
        accountCPrivateKey: ("0x" + "33".repeat(32)) as Hex,
        dryRun: false,
        reportMarkdownPath: mdPath,
        reportJsonPath: jsonPath,
        submissionProofPath: proofPath,
      });

      const a1 = report.cases.find((c) => c.id === "A1_IDENTITY_SPOOF");
      const a2 = report.cases.find((c) => c.id === "A2_CALL_ISOLATION");
      const b1 = report.cases.find((c) => c.id === "B1_SPONSORED_SUCCESS");
      expect(a1?.passed).toBe(false);
      expect(a1?.broadcastError).toContain("429");
      expect(a2?.passed).toBe(false);
      expect(a2?.broadcastError).toContain("429");
      expect(b1?.passed).toBe(false);
      expect(b1?.broadcastError).toContain("429");

      // This mock sponsor approves every request, so A1/A2 fail a mandatory prediction
      // ("the sponsor will decline") — a genuine FAIL. B1's prediction is right and its
      // broadcast then fails with a transport error: that is INCONCLUSIVE, never a FAIL.
      const first = (id: string, prefix: string) =>
        report.cases.find((c) => c.id === id)?.assertions?.find((a) => a.id.startsWith(prefix));
      expect(first("A1_IDENTITY_SPOOF", "preflight_block")?.status).toBe("FAIL");
      expect(first("A2_CALL_ISOLATION", "preflight_block")?.status).toBe("FAIL");
      expect(a1?.status).toBe("FAIL");
      expect(a2?.status).toBe("FAIL");
      expect(b1?.status).toBe("INCONCLUSIVE");
      expect(first("B1_SPONSORED_SUCCESS", "onchain_outcome")?.status).toBe("INCONCLUSIVE");
      expect(report.summary.passedCases).toBe(0);

      // The JSON written to disk agrees with the returned report.
      const written = JSON.parse(await readFile(jsonPath, "utf8")) as typeof report;
      expect(written.summary.statusCounts).toEqual(report.summary.statusCounts);
      expect(written.cases.map((c) => c.status)).toEqual(report.cases.map((c) => c.status));

      const proofContent = await readFile(proofPath, "utf8");
      expect(proofContent).toContain("INCONCLUSIVE");
      expect(proofContent).not.toContain("Account B executed a clean sponsored");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// ── v1.1.8: nonce management ────────────────────────────────────────────────
describe("Pending-nonce resolution & reservation", () => {
  it("resolvePendingNonce prefers the pending tag when supported", async () => {
    const client = {
      getTransactionCount: vi.fn(async ({ blockTag }: { blockTag?: string }) =>
        blockTag === "pending" ? 7 : 5,
      ),
    } as unknown as PublicClient;
    const res = await resolvePendingNonce(client, SENDER);
    expect(res).toMatchObject({ nonce: 7, latestNonce: 5, pendingNonce: 7, source: "pending", pendingSupported: true });
  });

  it("resolvePendingNonce falls back to latest explicitly when pending is unsupported", async () => {
    const client = {
      getTransactionCount: vi.fn(async ({ blockTag }: { blockTag?: string }) => {
        if (blockTag === "pending") throw new Error("unknown block tag");
        return 5;
      }),
    } as unknown as PublicClient;
    const res = await resolvePendingNonce(client, SENDER);
    expect(res).toMatchObject({ nonce: 5, latestNonce: 5, pendingNonce: null, source: "latest", pendingSupported: false });
  });

  it("PendingNonceManager hands out distinct sequential nonces in-process", async () => {
    const client = {
      getTransactionCount: vi.fn(async () => 5),
    } as unknown as PublicClient;
    const mgr = new PendingNonceManager(client);
    expect(await mgr.next(SENDER)).toBe(5);
    expect(await mgr.next(SENDER)).toBe(6);
    expect(await mgr.next(SENDER)).toBe(7);
    expect(mgr.lastReserved(SENDER)).toBe(7);
    mgr.clear(SENDER);
    expect(mgr.lastReserved(SENDER)).toBeUndefined();
    expect(await mgr.next(SENDER)).toBe(5);
  });

  it("PendingNonceManager respects a higher on-chain pending nonce arriving later", async () => {
    let chainNonce = 5;
    const client = {
      getTransactionCount: vi.fn(async () => chainNonce),
    } as unknown as PublicClient;
    const mgr = new PendingNonceManager(client);
    expect(await mgr.next(SENDER)).toBe(5);
    chainNonce = 10;
    expect(await mgr.next(SENDER)).toBe(10);
    expect(await mgr.next(SENDER)).toBe(11);
  });
});

// ── v1.1.8: preflight RPC-failure handling ──────────────────────────────────
describe("Preflight RPC-failure handling", () => {
  it("WARNs (does not crash) when the pending nonce tag is unsupported but latest matches", async () => {
    const client = {
      ...createMockClient(),
      getTransactionCount: vi.fn(async ({ blockTag }: { blockTag?: string }) => {
        if (blockTag === "pending") throw new Error("unknown block tag");
        return 5;
      }),
    } as unknown as PublicClient;
    const report = await runPreflightGuard({ client, tx: makeBaseTx(), sender: SENDER });
    expect(report.verdict).toBe("WARN");
    const senderCheck = report.checks.find((c) => c.id === "sender_state");
    expect(senderCheck?.severity).toBe("WARN");
    expect(senderCheck?.summary).toContain("'pending' nonce tag");
  });

  it("BLOCKs with the expected pending nonce when queued txs are ahead", async () => {
    const client = {
      ...createMockClient(),
      getTransactionCount: vi.fn(async ({ blockTag }: { blockTag?: string }) =>
        blockTag === "pending" ? 7 : 5,
      ),
    } as unknown as PublicClient;
    const report = await runPreflightGuard({ client, tx: makeBaseTx(), sender: SENDER });
    expect(report.verdict).toBe("BLOCK");
    expect(report.checks.find((c) => c.id === "sender_state")?.summary).toContain("expected 7");
  });

  it("BLOCKs (no crash) when the latest block lookup fails", async () => {
    const client = {
      ...createMockClient(),
      getBlock: vi.fn(async () => {
        throw new Error("block RPC down");
      }),
    } as unknown as PublicClient;
    const report = await runPreflightGuard({ client, tx: makeBaseTx(), sender: SENDER });
    expect(report.verdict).toBe("BLOCK");
    expect(report.checks.find((c) => c.id === "payload_bounds")?.summary).toContain("unavailable");
  });

  it("BLOCKs when the sender balance cannot be read", async () => {
    const client = {
      ...createMockClient(),
      getBalance: vi.fn(async () => {
        throw new Error("balance RPC down");
      }),
    } as unknown as PublicClient;
    const report = await runPreflightGuard({ client, tx: makeBaseTx(), sender: SENDER });
    expect(report.verdict).toBe("BLOCK");
    expect(report.checks.find((c) => c.id === "sender_state")?.summary).toContain("balance unavailable");
  });

  it("reports simulation-unavailable (not a claimed revert) on target transport errors", async () => {
    const base = createMockClient();
    const client = {
      ...base,
      call: vi.fn(async ({ to }: { to: Address }) => {
        if (to.toLowerCase() === PAYER.toLowerCase()) {
          return { data: "0x0000000000000000000000000000000000000000000000000000000000000001" };
        }
        throw new Error("ECONNREFUSED 127.0.0.1:8545");
      }),
    } as unknown as PublicClient;
    const report = await runPreflightGuard({ client, tx: makeBaseTx(), sender: SENDER });
    expect(report.verdict).toBe("BLOCK");
    const body = report.checks.find((c) => c.id === "body_simulation");
    expect(body?.summary).toContain("simulation unavailable");
    expect(body?.summary).not.toContain("REVERT-DRAIN RISK");
  });
});

// ── v1.1.8: guardedSend broadcast acceptance states ─────────────────────────
describe("GuardedSend broadcast acceptance states", () => {
  it("reports REJECTED when preflight blocks (never broadcast)", async () => {
    const res = await guardedSend({
      client: createMockClient({ bodyRevert: true }),
      senderPrivateKey: ("0x" + "11".repeat(32)) as Hex,
      tx: makeBaseTx({ data: REFERENCE_APP_CALLDATA.runRevert }),
      waitForReceipt: false,
    });
    expect(res.broadcasted).toBe(false);
    expect(res.broadcastState).toBe("REJECTED");
    expect(res.status).toBe("blocked");
  });

  it("treats 'already known' as ACCEPTED and proceeds to receipt polling", async () => {
    const key = ("0x" + "11".repeat(32)) as Hex;
    const minedReceipt = { transactionHash: TX_HASH_LIKE, status: "0x1", gasUsed: "0x5208" };
    const client = {
      ...createMockClient(),
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_sendRawTransaction") throw new Error("transaction already known");
        if (method === "eth_getTransactionReceipt") return minedReceipt;
        if (method === "eth_estimateGas") return "0x5dc0";
        throw new Error("archive unavailable");
      }),
    } as unknown as PublicClient;
    const res = await guardedSend({
      client,
      senderPrivateKey: key,
      tx: makeBaseTx(),
      waitForReceipt: true,
      receiptTimeoutMs: 1_000,
    });
    expect(res.broadcastState).toBe("ACCEPTED");
    expect(res.status).toBe("confirmed");
    expect(res.txHash).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

// ── v1.1.8: verification safety gate + judge demo ───────────────────────────
describe("Verification safety gate & judge demo", () => {
  it("assertLiveConfirmation rejects live mode without --confirm-live", () => {
    expect(() => assertLiveConfirmation({ dryRun: false, confirmLive: false })).toThrow(/--confirm-live/);
    expect(() => assertLiveConfirmation({})).toThrow(/--confirm-live/);
  });

  it("assertLiveConfirmation allows dry-run and explicitly confirmed live mode", () => {
    expect(() => assertLiveConfirmation({ dryRun: true, confirmLive: false })).not.toThrow();
    expect(() => assertLiveConfirmation({ dryRun: false, confirmLive: true })).not.toThrow();
  });

  it("runJudgeDemo covers simulated scenarios and labels Account B evidence as historical", async () => {
    const lines = await runJudgeDemo();
    const joined = lines.join("\n");
    expect(joined).toContain("[SIMULATED] 2. Sponsored success");
    expect(joined).toContain("[SIMULATED] 4b. Attribution (declined)");
    expect(joined).toContain("quotaReserved=");
    expect(joined).toContain("[HISTORICAL] 6. Account B control");
    expect(joined).toContain("0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987");
    expect(joined).toContain("No transactions were broadcast");
  });
});

// ── v1.1.9: keyless historical replay ───────────────────────────────────────
describe("Keyless historical replay (replay-proof)", () => {
  it("HISTORICAL_REPLAY_CASES pins the six v1.1.0 hashes with expected classifications", () => {
    expect(HISTORICAL_REPLAY_CASES).toHaveLength(6);
    expect(HISTORICAL_REPLAY_CASES.find((c) => c.label.startsWith("B2"))?.hash).toBe(
      "0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc",
    );
    expect(HISTORICAL_REPLAY_CASES.find((c) => c.label.startsWith("B4"))?.expected).toBe(
      "SPONSORED_SUCCESS",
    );
  });

  it("replayProof re-derives SPONSORED_APP_REVERT from a mocked B2-shaped receipt+log", async () => {
    const topics = encodeEventTopics({
      abi: CHALLENGE_SPONSOR_ABI,
      eventName: "QuotaReserved",
      args: { sender: SENDER, nonce: 5n },
    }) as Hex[];
    const data = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [330_000_000_000_000n, 19_670_000_000_000_000n],
    );
    const client = {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_getTransactionByHash") {
          return {
            hash: TX_HASH_LIKE,
            type: "0x53",
            from: SENDER,
            to: TARGET,
            nonce: "0x5",
            value: "0x0",
            gas: "0x249f0",
            input: REFERENCE_APP_CALLDATA.runRevert,
            blockNumber: "0x20ac500",
            blockHash: "0x" + "11".repeat(32),
            transactionIndex: "0x0",
            payer: PAYER,
            payerData: "0x",
          };
        }
        if (method === "eth_getTransactionReceipt") {
          return {
            transactionHash: TX_HASH_LIKE,
            type: "0x53",
            status: "0x0",
            from: SENDER,
            to: TARGET,
            blockNumber: "0x20ac500",
            blockHash: "0x" + "11".repeat(32),
            transactionIndex: "0x0",
            gasUsed: "0x85da",
            cumulativeGasUsed: "0x85da",
            effectiveGasPrice: "0x3b9aca00",
            logs: [{ address: PAYER, topics, data, logIndex: "0x0" }],
          };
        }
        if (method === "eth_getBlockByNumber") return { baseFeePerGas: "0x3b9aca00" };
        throw new Error(`Unexpected RPC: ${method}`);
      }),
      getBlock: vi.fn(async () => ({ number: 0x20ac500n, baseFeePerGas: 1_000_000_000n })),
      getBalance: vi.fn(async () => {
        throw new Error("pruned (mock)");
      }),
      readContract: vi.fn(async () => {
        throw new Error("pruned (mock)");
      }),
    } as unknown as PublicClient;

    const rows = await replayProof(client, [
      { label: "B2 mock", hash: TX_HASH_LIKE, expected: "SPONSORED_APP_REVERT" },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.match).toBe(true);
    expect(rows[0]?.classification).toBe("SPONSORED_APP_REVERT");
    expect(rows[0]?.quotaReservedWei).toBe("330000000000000");
    expect(rows[0]?.evidenceConfidence).toBe("CONFIRMED");
    expect(rows[0]?.evidenceState).toBe("confirmed");
    expect(formatReplayRowLine(rows[0]!)).toContain("confidence=CONFIRMED evidenceState=confirmed");
  });

  it("replayProof reports consistent evidenceConfidence labels for all six historical cases (A1, A2, B1, B2, B3, B4)", async () => {
    const fixture = await loadChainEvidenceFixture();
    const client = createFixtureClient(fixture.calls);
    const rows = await replayProof(client);
    expect(rows).toHaveLength(6);

    const byPrefix = (prefix: string) => {
      const row = rows.find((r) => r.label.startsWith(prefix));
      expect(row, `missing row ${prefix}`).toBeDefined();
      return row!;
    };

    const expectedConfidence: Record<string, "CONFIRMED" | "CORROBORATED"> = {
      A1: "CORROBORATED",
      A2: "CORROBORATED",
      B1: "CONFIRMED",
      B2: "CONFIRMED",
      B3: "CONFIRMED",
      B4: "CONFIRMED",
    };

    for (const [id, confidence] of Object.entries(expectedConfidence)) {
      const row = byPrefix(id);
      expect(row.match, `${id} classification mismatch`).toBe(true);
      expect(row.evidenceConfidence, `${id} confidence`).toBe(confidence);
      const line = formatReplayRowLine(row);
      expect(line).toContain(`confidence=${confidence}`);
      expect(line).toContain(`evidenceState=${row.evidenceState}`);
      expect(line).not.toMatch(/\bevidence=confirmed\b/);
    }
  });
});

// ── v1.1.9: submission lifecycle, unknown-vs-zero ──────────────────────────
describe("v1.1.9 Guarded-send submission lifecycle", () => {
  const KEY = ("0x" + "11".repeat(32)) as Hex;
  const TX_HASH = ("0x" + "aa".repeat(32)) as Hex;
  const RECEIPT = (status: Hex) => ({
    transactionHash: TX_HASH,
    transactionIndex: "0x0",
    blockHash: ("0x" + "cd".repeat(32)) as Hex,
    blockNumber: "0x20b9a78",
    from: SENDER,
    cumulativeGasUsed: "0x85da",
    gasUsed: "0x85da",
    effectiveGasPrice: "0x3b9aca00",
    logs: [],
    status,
  });
  /** A passing preflight with every raw RPC method routed by `route`. */
  const routing = (route: (method: string) => unknown): PublicClient =>
    ({
      ...createMockClient(),
      request: vi.fn(async ({ method }: { method: string }) => route(method)),
    }) as unknown as PublicClient;
  const send = (client: PublicClient, extra: { waitForReceipt?: boolean; receiptTimeoutMs?: number } = {}) =>
    guardedSend({ client, tx: makeBaseTx(), senderPrivateKey: KEY, ...extra });

  it("a blocked send was never submitted", async () => {
    const res = await guardedSend({
      client: createMockClient({ willPayReturn: ("0x" + "00".repeat(32)) as Hex }),
      tx: makeBaseTx(),
      senderPrivateKey: KEY,
    });
    expect(res).toMatchObject({
      broadcasted: false,
      broadcastState: "REJECTED",
      status: "blocked",
      submission: "NOT_SUBMITTED",
      inclusion: "NOT_APPLICABLE",
      execution: "NOT_APPLICABLE",
    });
  });

  it("accepted without waiting is PENDING, with execution still unknown", async () => {
    const res = await send(routing((m) => (m === "eth_sendRawTransaction" ? TX_HASH : null)), { waitForReceipt: false });
    expect(res).toMatchObject({
      broadcastState: "ACCEPTED",
      status: "broadcasted",
      submission: "ACCEPTED",
      inclusion: "PENDING",
      execution: "UNKNOWN",
      txHash: TX_HASH,
    });
  });

  it("a node that answered with an error rejected the transaction; the legacy field still says UNKNOWN", async () => {
    const res = await send(
      routing((m) => {
        if (m === "eth_sendRawTransaction") throw Object.assign(new Error("intrinsic gas too low"), { code: -32000 });
        return null;
      }),
    );
    expect(res).toMatchObject({
      broadcastState: "UNKNOWN",
      submission: "REJECTED",
      inclusion: "NOT_APPLICABLE",
      execution: "NOT_APPLICABLE",
      status: "unconfirmed",
    });
    // The locally computed hash is kept so the caller can check before retrying the nonce.
    expect(res.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(res.receiptError).toContain("rejected by the node");
  });

  it("a failed send without any node answer leaves acceptance unknown", async () => {
    const res = await send(routing(() => {
      throw new Error("socket hang up");
    }));
    expect(res).toMatchObject({ broadcastState: "UNKNOWN", submission: "UNKNOWN", inclusion: "UNKNOWN" });
  });

  it("an occupied nonce is not reported as a rejection", async () => {
    const res = await send(routing(() => Promise.reject(Object.assign(new Error("nonce too low"), { code: -32000 }))));
    expect(res).toMatchObject({ submission: "UNKNOWN", inclusion: "UNKNOWN", execution: "UNKNOWN" });
  });

  it("after a receipt timeout, pending, not found and unknown are three different observations", async () => {
    const afterTimeout = (lookup: () => unknown): PublicClient =>
      routing((m) => {
        if (m === "eth_sendRawTransaction") return TX_HASH;
        if (m === "eth_getTransactionReceipt") return null;
        if (m === "eth_getTransactionByHash") return lookup();
        return null;
      });
    const opts = { receiptTimeoutMs: 5 };
    expect(await send(afterTimeout(() => ({ hash: TX_HASH })), opts)).toMatchObject({ inclusion: "PENDING", execution: "UNKNOWN" });
    expect(await send(afterTimeout(() => null), opts)).toMatchObject({ inclusion: "NOT_FOUND", execution: "UNKNOWN" });
    expect(await send(afterTimeout(() => Promise.reject(new Error("pruned"))), opts)).toMatchObject({ inclusion: "UNKNOWN" });
  });

  it("a failing receipt wait leaves inclusion unknown, not pending", async () => {
    const res = await send(
      routing((m) => {
        if (m === "eth_sendRawTransaction") return TX_HASH;
        throw new Error("gateway timeout");
      }),
      { receiptTimeoutMs: 5 },
    );
    expect(res).toMatchObject({ submission: "ACCEPTED", inclusion: "UNKNOWN", execution: "UNKNOWN", status: "unconfirmed" });
  });

  it("a receipt decides inclusion and execution", async () => {
    for (const [status, execution] of [
      ["0x1", "SUCCESS"],
      ["0x0", "REVERTED"],
    ] as const) {
      const res = await send(
        routing((m) => (m === "eth_sendRawTransaction" ? TX_HASH : m === "eth_getTransactionReceipt" ? RECEIPT(status) : null)),
      );
      expect(res).toMatchObject({ submission: "ACCEPTED", inclusion: "INCLUDED", execution, status: "confirmed" });
    }
  });
});

describe("v1.1.9 Preflight: unavailable is not zero, and not a sponsor decision", () => {
  const check = (report: Awaited<ReturnType<typeof runPreflightGuard>>, id: string) =>
    report.checks.find((c) => c.id === id)!;

  it("an unreadable payer fails closed and is flagged as a simulation gap", async () => {
    const client = {
      ...createMockClient(),
      getCode: vi.fn(async ({ address }: { address: Address }) => {
        if (address.toLowerCase() === PAYER.toLowerCase()) throw new Error("state pruned");
        return "0x";
      }),
    } as unknown as PublicClient;
    const report = await runPreflightGuard({ client, tx: makeBaseTx(), sender: SENDER });
    expect(report.verdict).toBe("BLOCK");
    expect(check(report, "payer_auth").severity).toBe("FAIL");
    expect(check(report, "payer_auth").summary).toContain("payer code unavailable");
    expect(check(report, "payer_auth").details?.simulationUnavailable).toBe(true);
  });

  it("a failed willPay call is 'simulation unavailable', not 'the sponsor declined'", async () => {
    const base = createMockClient();
    const client = {
      ...base,
      call: vi.fn(async (args: { to: Address }) => {
        if (args.to.toLowerCase() === PAYER.toLowerCase()) throw new Error("fetch failed");
        return (base.call as ReturnType<typeof vi.fn>)(args);
      }),
    } as unknown as PublicClient;
    const report = await runPreflightGuard({ client, tx: makeBaseTx(), sender: SENDER });
    expect(report.verdict).toBe("BLOCK");
    expect(check(report, "payer_auth").summary).toContain("simulation unavailable");
    expect(check(report, "payer_auth").summary).not.toContain("explicitly returned false");
    expect(check(report, "payer_auth").details?.simulationUnavailable).toBe(true);
  });

  it("an explicit false from willPay is reported as the sponsor's own decision", async () => {
    const report = await runPreflightGuard({
      client: createMockClient({ willPayReturn: ("0x" + "00".repeat(32)) as Hex }),
      tx: makeBaseTx(),
      sender: SENDER,
    });
    expect(check(report, "payer_auth").summary).toContain("explicitly returned false");
    expect(check(report, "payer_auth").details?.simulationUnavailable).toBeUndefined();
  });

  it("an unreadable sender balance is 'unknown', not 0", async () => {
    const client = {
      ...createMockClient(),
      getBalance: vi.fn(async () => {
        throw new Error("state pruned");
      }),
    } as unknown as PublicClient;
    const report = await runPreflightGuard({ client, tx: makeBaseTx(), sender: SENDER });
    expect(check(report, "sender_state").details?.ordinaryBalanceWei).toBe("unknown");
    expect(report.verdict).toBe("BLOCK");
  });
});

describe("v1.1.9 Pool monitor: unknown is not zero", () => {
  it("an unreadable vault balance is reported as unknown, never as 0", async () => {
    const base = createMockClient();
    const client = {
      ...base,
      readContract: vi.fn(async (args: { functionName: string }) => {
        if (args.functionName === "lockedBalanceOf") throw new Error("state pruned");
        return (base.readContract as ReturnType<typeof vi.fn>)(args);
      }),
    } as unknown as PublicClient;
    const [snap] = await snapshotSponsorPools({ client, sponsors: [{ address: PAYER }] });
    expect(snap.lockedBalanceUnknown).toBe(true);
    expect(snap.alerts.length).toBeGreaterThan(0);
    expect(formatPoolSnapshotText(snap)).toContain("UNKNOWN");
  });

  it("an unreadable sponsor code leaves the payer kind unverified and says so", async () => {
    const client = {
      ...createMockClient(),
      getCode: vi.fn(async () => {
        throw new Error("state pruned");
      }),
    } as unknown as PublicClient;
    const [snap] = await snapshotSponsorPools({ client, sponsors: [{ address: PAYER }] });
    expect(snap.payerKindUnverified).toBe(true);
    expect(snap.alerts.length).toBeGreaterThan(0);
  });
});

describe("v1.1.9 Secret scan: public hashes and reviewed values", () => {
  // Pseudo-random 32-byte values, so none of them looks like a test dummy.
  const hex = (seed: number): string => {
    let x = (seed * 2654435761) >>> 0;
    return (
      "0x" +
      Array.from({ length: 64 }, () => {
        x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
        return "0123456789abcdef"[x >>> 28];
      }).join("")
    );
  };
  const STRAY = hex(1);
  const REVIEWED = hex(2);
  const BLOCK = hex(3);

  async function scanWith(files: Record<string, string>) {
    const dir = await mkdtemp(join(tmpdir(), "pharos-secret-"));
    try {
      for (const [rel, content] of Object.entries(files)) {
        await mkdir(dirname(join(dir, rel)), { recursive: true });
        await writeFile(join(dir, rel), content, "utf8");
      }
      return await scanWorkspaceForSecrets(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const reasons = async (files: Record<string, string>) => (await scanWith(files)).findings.map((f) => f.reason);

  it("a hash named by a txHash or blockHash field is public wherever it appears", async () => {
    const tx = hex(4);
    expect(
      await reasons({
        "report.json": `{"txHash":"${tx}","blockHash":"${BLOCK}"}`,
        "notes.md": `pinned to ${BLOCK}; transaction ${tx}`,
      }),
    ).toEqual([]);
  });

  it("a 32-byte literal that nothing names is still a finding", async () => {
    expect(await reasons({ "notes.md": `value ${STRAY}` })).toEqual([expect.stringContaining("1 unexplained")]);
  });

  it("the reviewed list accepts exactly its own values, nothing more from the same file", async () => {
    expect(
      await reasons({
        "evidence/reviewed-hex.txt": `${REVIEWED}  # event topic of a public log\n`,
        "evidence/chain.json": `{"topics":["${REVIEWED}"],"other":"${STRAY}"}`,
      }),
    ).toEqual([expect.stringContaining("1 unexplained")]);
  });

  it("a reviewed value assigned to a key-like name is still a finding", async () => {
    expect(
      await reasons({
        "evidence/reviewed-hex.txt": `${REVIEWED}\n`,
        "config.json": `{"senderPrivateKey": "${REVIEWED}"}`,
      }),
    ).toContain("Contains a 32-byte hex assigned to a private/secret key name");
  });

  it("the repository itself scans clean, reviewed list included", async () => {
    const result = await scanWorkspaceForSecrets(join(import.meta.dirname, ".."));
    expect(result.findings).toEqual([]);
    expect(result.passed).toBe(true);
  });
});
