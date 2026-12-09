import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { encodeEventTopics, encodeAbiParameters, type Address, type Hex, type PublicClient } from "viem";
import { attributeTransactionFee } from "../src/diagnostics/feeAttribution.js";
import { runPreflightGuard } from "../src/guard/preflight.js";
import { snapshotSponsorPools } from "../src/monitor/poolMonitor.js";
import { scanWorkspaceForSecrets } from "../src/security/secretScan.js";
import { CHALLENGE_SPONSOR_ABI } from "../src/protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
} from "../src/protocol/constants.js";
import type { SponsoredTxUnsigned } from "../src/protocol/tx0x53.js";

const SENDER: Address = "0x1111111111111111111111111111111111111111";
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
});

describe("Sponsor Pool Monitor", () => {
  it("flags CRITICAL on pending withdrawal and reports healthy vault metrics otherwise", async () => {
    const healthyClient = createMockClient({ lockedBalance: 410n * 10n ** 18n });
    const [healthy] = await snapshotSponsorPools({
      client: healthyClient,
      sponsors: [{ address: PAYER, label: "ChallengeSponsor" }],
    });
    expect(healthy.health).toBe("HEALTHY");
    expect(healthy.vaultMaxGasPriceWei).toBe(20_000_000_000n);
    expect(healthy.alerts).toHaveLength(0);

    const exitingClient = createMockClient({
      lockedBalance: 410n * 10n ** 18n,
      withdrawal: [10n * 10n ** 18n, 34_300_000n],
    });
    const [critical] = await snapshotSponsorPools({
      client: exitingClient,
      sponsors: [{ address: PAYER, label: "ChallengeSponsor" }],
    });
    expect(critical.health).toBe("CRITICAL");
    expect(critical.alerts[0]).toContain("Pending withdrawal");
  });
});

describe("Workspace Secret Scanner", () => {
  it("passes clean workspaces and flags leaked .env private keys or hardcoded assignments", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pharos-scan-"));
    try {
      const dummyKey = "0x" + "ab".repeat(32);
      await writeFile(join(dir, ".env"), `PRIVATE_KEY_A=${dummyKey}\n`);
      await writeFile(join(dir, "README.md"), "# Safe docs\n");

      const clean = await scanWorkspaceForSecrets(dir);
      expect(clean.passed).toBe(true);
      expect(clean.findings).toHaveLength(0);

      await writeFile(join(dir, "leaked.md"), `oops: ${dummyKey}\n`);
      const leaked = await scanWorkspaceForSecrets(dir);
      expect(leaked.passed).toBe(false);
      expect(leaked.findings[0]?.file).toBe("leaked.md");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
