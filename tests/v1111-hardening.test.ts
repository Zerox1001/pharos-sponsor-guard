import { describe, expect, it, vi } from "vitest";
import {
  encodeAbiParameters,
  encodeEventTopics,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  ChallengeSponsorAdapter,
  attributeTransactionFee,
  collectAttributionEvidence,
  interpretAttributionEvidence,
  parseSponsorTrace,
  type TraceResponse,
} from "../src/diagnostics/feeAttribution.js";
import {
  getDefaultNonceCoordinator,
  guardedSend,
  releaseDefaultNonceReservation,
} from "../src/guard/guardedSend.js";
import { runPreflightGuard } from "../src/guard/preflight.js";
import { CHALLENGE_SPONSOR_ABI } from "../src/protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  INTERFACE_IDS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
} from "../src/protocol/constants.js";
import type { SponsoredTxUnsigned } from "../src/protocol/tx0x53.js";
import {
  InProcessNonceCoordinator,
  NonceReservationError,
  PendingNonceManager,
} from "../src/rpc/client.js";

const SENDER_KEY = ("0x" + "22".repeat(32)) as Hex;
const SENDER = privateKeyToAccount(SENDER_KEY).address;
const OTHER_SENDER: Address = "0x3333333333333333333333333333333333333333";
const PAYER: Address = ATLANTIC_CONTRACTS.challengeSponsor;
const TARGET: Address = ATLANTIC_CONTRACTS.referenceApp;
const REGISTRY: Address = ATLANTIC_CONTRACTS.sponsorRegistry;
const TX_HASH: Hex = ("0x" + "aa".repeat(32)) as Hex;
const SIBLING_HASH: Hex = ("0x" + "bb".repeat(32)) as Hex;
const BLOCK_HASH: Hex = ("0x" + "cc".repeat(32)) as Hex;

function makeTx(overrides: Partial<SponsoredTxUnsigned> = {}): SponsoredTxUnsigned {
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

function makePreflightClient(overrides: {
  senderNonce?: number;
  senderBalance?: bigint;
  bodyRevert?: boolean;
  willPayReturn?: Hex;
  pendingUnsupported?: boolean;
  sendHandler?: (method: string, params?: unknown) => Promise<unknown>;
} = {}): PublicClient {
  const {
    senderNonce = 5,
    senderBalance = 20_000_000_000_000_000n,
    bodyRevert = false,
    willPayReturn = ("0x" + "0".repeat(63) + "1") as Hex,
    pendingUnsupported = false,
    sendHandler,
  } = overrides;

  return {
    getBlock: vi.fn(async () => ({ number: 34_260_000n, baseFeePerGas: 1_000_000_000n })),
    getChainId: vi.fn(async () => Number(PHAROS_ATLANTIC.chainId)),
    getTransactionCount: vi.fn(async ({ blockTag }: { blockTag?: string }) => {
      if (pendingUnsupported && blockTag === "pending") {
        throw new Error("pending block tag unsupported");
      }
      return senderNonce;
    }),
    getCode: vi.fn(async ({ address }: { address: Address }) =>
      address.toLowerCase() === PAYER.toLowerCase() ? "0x60806040" : "0x",
    ),
    getBalance: vi.fn(async () => senderBalance),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case "lockedBalanceOf":
          return 410n * 10n ** 18n;
        case "withdrawalOf":
          return [0n, 0n] as const;
        case "paused":
          return false;
        case "maxGasPriceOf":
          return 20_000_000_000n;
        case "checkPayment":
          return [0, 300_000_000_000_000n, 20_000_000_000_000_000n] as const;
        default:
          throw new Error(`Unexpected readContract: ${functionName}`);
      }
    }),
    call: vi.fn(async ({ to }: { to: Address }) => {
      if (to.toLowerCase() === PAYER.toLowerCase()) return { data: willPayReturn };
      if (bodyRevert) throw new Error("execution reverted: ZeroInput()");
      return { data: "0x0000000000000000000000000000000000000000000000000000000000000001" };
    }),
    estimateGas: vi.fn(async () => 25_000n),
    request: vi.fn(async ({ method, params }: { method: string; params?: unknown }) => {
      if (sendHandler) return sendHandler(method, params);
      if (method === "eth_sendRawTransaction") return TX_HASH;
      return "0x61a8";
    }),
  } as unknown as PublicClient;
}

describe("Fix 1 — Nonce coordination in guardedSend", () => {
  it("allows at most one broadcast when two concurrent guardedSend calls share (sender, nonce)", async () => {
    let broadcastCalls = 0;
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((r) => {
      releaseSend = r;
    });

    const client = makePreflightClient({
      sendHandler: async (method) => {
        if (method === "eth_sendRawTransaction") {
          broadcastCalls += 1;
          await sendGate;
          return TX_HASH;
        }
        return "0x61a8";
      },
    });
    const coordinator = new InProcessNonceCoordinator();

    const p1 = guardedSend({
      client,
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: coordinator,
    });
    const p2 = guardedSend({
      client,
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: coordinator,
    });

    await expect(p2).rejects.toBeInstanceOf(NonceReservationError);
    releaseSend();
    const res1 = await p1;
    expect(res1.status).toBe("broadcasted");
    expect(broadcastCalls).toBe(1);
    expect(coordinator.inspect(SENDER, 5n)?.state).toBe("COMMITTED");
  });

  it("blocks concurrent in-process calls even across two distinct client instances", async () => {
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((r) => {
      releaseSend = r;
    });
    const makeSlow = () =>
      makePreflightClient({
        sendHandler: async (method) => {
          if (method === "eth_sendRawTransaction") {
            await sendGate;
            return TX_HASH;
          }
          return "0x61a8";
        },
      });

    const p1 = guardedSend({
      client: makeSlow(),
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    const p2 = guardedSend({
      client: makeSlow(),
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });

    await expect(p2).rejects.toThrow(/already reserved in state IN_FLIGHT/i);
    releaseSend();
    await expect(p1).resolves.toMatchObject({ status: "broadcasted" });
  });

  it("releases the nonce reservation on blocked preflight so retry succeeds", async () => {
    const coordinator = new InProcessNonceCoordinator();
    const blocked = await guardedSend({
      client: makePreflightClient({ bodyRevert: true }),
      tx: makeTx({ nonce: 5n, data: REFERENCE_APP_CALLDATA.runRevert }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: coordinator,
    });
    expect(blocked.status).toBe("blocked");
    expect(coordinator.inspect(SENDER, 5n)).toBeUndefined();

    const retried = await guardedSend({
      client: makePreflightClient(),
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: coordinator,
    });
    expect(retried.status).toBe("broadcasted");
  });

  it("releases the nonce reservation on explicit node rejection (submission=REJECTED)", async () => {
    const coordinator = new InProcessNonceCoordinator();
    const rejectedClient = makePreflightClient({
      sendHandler: async (method) => {
        if (method === "eth_sendRawTransaction") {
          throw Object.assign(new Error("intrinsic gas too low"), { code: -32000 });
        }
        return "0x61a8";
      },
    });
    const rejected = await guardedSend({
      client: rejectedClient,
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: coordinator,
    });
    expect(rejected.submission).toBe("REJECTED");
    expect(coordinator.inspect(SENDER, 5n)).toBeUndefined();

    const retried = await guardedSend({
      client: makePreflightClient(),
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: coordinator,
    });
    expect(retried.submission).toBe("ACCEPTED");
  });

  it("keeps the reservation on ACCEPTED and refuses a second guardedSend with the same nonce", async () => {
    const client = makePreflightClient();
    const first = await guardedSend({
      client,
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(first.submission).toBe("ACCEPTED");

    await expect(
      guardedSend({
        client,
        tx: makeTx({ nonce: 5n }),
        senderPrivateKey: SENDER_KEY,
        waitForReceipt: false,
      }),
    ).rejects.toThrow(/already reserved in state COMMITTED/i);
  });

  it("keeps the reservation on UNKNOWN send outcome to prevent unsafe automatic rebroadcast", async () => {
    const coordinator = new InProcessNonceCoordinator();
    const flakyClient = makePreflightClient({
      sendHandler: async (method) => {
        if (method === "eth_sendRawTransaction") {
          throw new Error("socket hang up");
        }
        return "0x61a8";
      },
    });

    const first = await guardedSend({
      client: flakyClient,
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: coordinator,
    });
    expect(first.submission).toBe("UNKNOWN");
    expect(first.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(coordinator.inspect(SENDER, 5n)?.state).toBe("UNKNOWN");
    expect(coordinator.inspect(SENDER, 5n)?.txHash).toBe(first.txHash);

    await expect(
      guardedSend({
        client: makePreflightClient(),
        tx: makeTx({ nonce: 5n }),
        senderPrivateKey: SENDER_KEY,
        waitForReceipt: false,
        nonceCoordinator: coordinator,
      }),
    ).rejects.toThrow(/already reserved in state UNKNOWN/i);

    // Caller can explicitly release after verifying non-inclusion on-chain
    coordinator.release(SENDER, 5n);
    const afterVerify = await guardedSend({
      client: makePreflightClient(),
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: coordinator,
    });
    expect(afterVerify.submission).toBe("ACCEPTED");
  });

  it("supports sequential transactions with increasing nonces using PendingNonceManager without mutating tx.nonce", async () => {
    let onChainNonce = 5;
    const client = makePreflightClient({
      sendHandler: async (method) => {
        if (method === "eth_sendRawTransaction") {
          onChainNonce += 1;
          return TX_HASH;
        }
        return "0x61a8";
      },
    });
    (client.getTransactionCount as ReturnType<typeof vi.fn>).mockImplementation(
      async () => onChainNonce,
    );

    const manager = new PendingNonceManager(client);
    const n1 = BigInt(await manager.next(SENDER));
    const tx1 = makeTx({ nonce: n1 });
    const r1 = await guardedSend({
      client,
      tx: tx1,
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: manager,
    });
    expect(r1.submission).toBe("ACCEPTED");
    expect(tx1.nonce).toBe(5n);

    const n2 = BigInt(await manager.next(SENDER));
    expect(n2).toBe(6n);
    const tx2 = makeTx({ nonce: n2 });
    const r2 = await guardedSend({
      client,
      tx: tx2,
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
      nonceCoordinator: manager,
    });
    expect(r2.submission).toBe("ACCEPTED");
    expect(tx2.nonce).toBe(6n);
  });

  it("allows callers using the default coordinator to inspect and recover an UNKNOWN slot after verifying non-inclusion", async () => {
    let failSend = true;
    const client = makePreflightClient({
      sendHandler: async (method) => {
        if (method === "eth_sendRawTransaction") {
          if (failSend) throw new Error("socket hang up");
          return TX_HASH;
        }
        return "0x61a8";
      },
    });

    const first = await guardedSend({
      client,
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(first.submission).toBe("UNKNOWN");
    expect(getDefaultNonceCoordinator(client).inspect(SENDER, 5n)?.state).toBe("UNKNOWN");

    // Rebroadcast is blocked while slot remains UNKNOWN on the default coordinator
    await expect(
      guardedSend({
        client,
        tx: makeTx({ nonce: 5n }),
        senderPrivateKey: SENDER_KEY,
        waitForReceipt: false,
      }),
    ).rejects.toBeInstanceOf(NonceReservationError);

    // After verifying first.txHash is not on-chain, release via default coordinator helper
    releaseDefaultNonceReservation(client, SENDER, 5n);
    expect(getDefaultNonceCoordinator(client).inspect(SENDER, 5n)).toBeUndefined();

    failSend = false;
    const retried = await guardedSend({
      client,
      tx: makeTx({ nonce: 5n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(retried.submission).toBe("ACCEPTED");
  });

  it("PendingNonceManager.next() never returns a nonce reserved or committed via tryReserve()", async () => {
    const client = makePreflightClient({ senderNonce: 5 });
    const manager = new PendingNonceManager(client);

    // Reserve nonce 5 IN_FLIGHT and mark nonce 6 COMMITTED and nonce 7 UNKNOWN
    expect(manager.tryReserve(SENDER, 5n).reserved).toBe(true);
    expect(manager.tryReserve(SENDER, 6n).reserved).toBe(true);
    manager.mark(SENDER, 6n, "COMMITTED", TX_HASH);
    expect(manager.tryReserve(SENDER, 7n).reserved).toBe(true);
    manager.mark(SENDER, 7n, "UNKNOWN", SIBLING_HASH);

    // next() must skip 5 (IN_FLIGHT), 6 (COMMITTED), and 7 (UNKNOWN) -> 8
    const allocated = await manager.next(SENDER);
    expect(allocated).toBe(8);
  });

  it("pruneCommittedBelow prunes only COMMITTED slots strictly below confirmedNonce and never prunes IN_FLIGHT or UNKNOWN", async () => {
    const client = makePreflightClient({ senderNonce: 6 });
    const manager = new PendingNonceManager(client);

    manager.tryReserve(SENDER, 3n);
    manager.mark(SENDER, 3n, "COMMITTED", TX_HASH);
    manager.tryReserve(SENDER, 4n); // IN_FLIGHT
    manager.tryReserve(SENDER, 5n);
    manager.mark(SENDER, 5n, "UNKNOWN", SIBLING_HASH);
    manager.tryReserve(SENDER, 6n);
    manager.mark(SENDER, 6n, "COMMITTED", TX_HASH);

    const pruned = manager.pruneCommittedBelow(SENDER, 6n);
    expect(pruned).toBe(1);
    expect(manager.inspect(SENDER, 3n)).toBeUndefined();
    expect(manager.inspect(SENDER, 4n)?.state).toBe("IN_FLIGHT");
    expect(manager.inspect(SENDER, 5n)?.state).toBe("UNKNOWN");
    expect(manager.inspect(SENDER, 6n)?.state).toBe("COMMITTED");

    // Calling next() with latestNonce=7 auto-prunes COMMITTED 6n while keeping IN_FLIGHT 4n and UNKNOWN 5n
    (client.getTransactionCount as ReturnType<typeof vi.fn>).mockResolvedValue(7);
    const nextNonce = await manager.next(SENDER);
    expect(nextNonce).toBe(7);
    expect(manager.inspect(SENDER, 6n)).toBeUndefined();
    expect(manager.inspect(SENDER, 4n)?.state).toBe("IN_FLIGHT");
    expect(manager.inspect(SENDER, 5n)?.state).toBe("UNKNOWN");
  });
});

describe("Fix 2 — Conservative same-block fee attribution", () => {
  const FEE = 34_233n * 1_000_000_000n;

  function makeSameBlockClient(params: {
    siblingTxs: Array<{ hash: Hex; from: Address; to: Address | null; payer?: Address }>;
    logs?: Array<{ address: Address; topics: Hex[]; data: Hex; logIndex: Hex }>;
    senderDelta?: bigint;
    vaultDelta?: bigint;
    quotaDelta?: bigint;
    traceResponse?: TraceResponse | null;
  }): PublicClient {
    const {
      siblingTxs,
      logs = [],
      senderDelta = 0n,
      vaultDelta = -FEE,
      quotaDelta = -330_000_000_000_000n,
      traceResponse,
    } = params;
    const baseTx = {
      hash: TX_HASH,
      type: "0x53" as Hex,
      from: SENDER,
      to: TARGET,
      nonce: "0x5" as Hex,
      value: "0x0" as Hex,
      gas: "0x249f0" as Hex,
      maxFeePerGas: "0x77359400" as Hex,
      input: REFERENCE_APP_CALLDATA.runRevert,
      blockNumber: "0x64" as Hex,
      blockHash: BLOCK_HASH,
      transactionIndex: "0x0" as Hex,
      payer: PAYER,
      payerData: "0x" as Hex,
    };
    const receipt = {
      transactionHash: TX_HASH,
      type: "0x53" as Hex,
      status: "0x0" as Hex,
      from: SENDER,
      to: TARGET,
      blockNumber: "0x64" as Hex,
      blockHash: BLOCK_HASH,
      transactionIndex: "0x0" as Hex,
      gasUsed: "0x85b9" as Hex, // 34233
      cumulativeGasUsed: "0x85b9" as Hex,
      effectiveGasPrice: "0x3b9aca00" as Hex, // 1 gwei
      logs,
    };

    return {
      getBlock: vi.fn(async () => ({
        number: 100n,
        hash: BLOCK_HASH,
        timestamp: 1796902800n,
        baseFeePerGas: 1_000_000_000n,
      })),
      getBalance: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) =>
        blockNumber === 99n ? 20_000_000_000_000_000n : 20_000_000_000_000_000n + senderDelta,
      ),
      readContract: vi.fn(async ({ functionName, blockNumber }: { functionName: string; blockNumber: bigint }) => {
        if (functionName === "lockedBalanceOf") {
          return blockNumber === 99n ? 410n * 10n ** 18n : 410n * 10n ** 18n + vaultDelta;
        }
        if (functionName === "remainingBudgetWei") {
          return blockNumber === 99n ? 20_000_000_000_000_000n : 20_000_000_000_000_000n + quotaDelta;
        }
        throw new Error(`Unexpected readContract: ${functionName}`);
      }),
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_getTransactionByHash") return baseTx;
        if (method === "eth_getTransactionReceipt") return receipt;
        if (method === "eth_getBlockByNumber") {
          return { number: "0x64", hash: BLOCK_HASH, transactions: [baseTx, ...siblingTxs] };
        }
        if (method === "debug_traceTransaction") {
          if (traceResponse !== undefined) return traceResponse;
          throw Object.assign(new Error("trace unavailable"), { status: 403 });
        }
        throw new Error(`Unexpected method: ${method}`);
      }),
    } as unknown as PublicClient;
  }

  it("still uses block-delta fallback in a single-transaction block", async () => {
    const client = makeSameBlockClient({
      siblingTxs: [],
      senderDelta: -FEE,
      vaultDelta: 0n,
      quotaDelta: 0n,
    });
    const res = await attributeTransactionFee(client, TX_HASH, REGISTRY, undefined, {
      adapter: new ChallengeSponsorAdapter(),
    });
    expect(res.classification).toBe("SPONSOR_DECLINED_SENDER_PAID");
    expect(res.feeBearer).toBe("SENDER_ORDINARY_BALANCE");
    expect(res.reasons).not.toContain("SAME_BLOCK_ACTIVITY_AMBIGUOUS");
  });

  it("refuses to classify a declined tx as SPONSORED_APP_REVERT when another approved tx from the same sender is in the same block", async () => {
    const client = makeSameBlockClient({
      siblingTxs: [{ hash: SIBLING_HASH, from: SENDER, to: TARGET, payer: PAYER }],
      senderDelta: -FEE,
      vaultDelta: -FEE,
      quotaDelta: -330_000_000_000_000n,
    });
    const res = await attributeTransactionFee(client, TX_HASH, REGISTRY, undefined, {
      adapter: new ChallengeSponsorAdapter(),
    });
    expect(res.classification).toBe("SPONSORED_UNRESOLVED");
    expect(res.feeBearer).toBe("UNRESOLVED");
    expect(res.evidenceConfidence).toBe("UNRESOLVED");
    expect(res.reasons).toContain("SAME_BLOCK_ACTIVITY_AMBIGUOUS");
  });

  it("refuses to attribute shared SponsorRegistry vault movement from a sibling tx to this transaction", async () => {
    const client = makeSameBlockClient({
      siblingTxs: [{ hash: SIBLING_HASH, from: OTHER_SENDER, to: REGISTRY }],
      senderDelta: 0n,
      vaultDelta: -FEE,
      quotaDelta: 0n,
    });
    const res = await attributeTransactionFee(client, TX_HASH, REGISTRY, undefined, {
      adapter: new ChallengeSponsorAdapter(),
    });
    expect(res.classification).toBe("SPONSORED_UNRESOLVED");
    expect(res.feeBearer).toBe("UNRESOLVED");
    expect(res.reasons).toContain("SAME_BLOCK_ACTIVITY_AMBIGUOUS");
  });

  it("does not let another sender's same-block tx using the same payer settle this transaction's fee bearer", async () => {
    const client = makeSameBlockClient({
      siblingTxs: [{ hash: SIBLING_HASH, from: OTHER_SENDER, to: TARGET, payer: PAYER }],
      senderDelta: 0n,
      vaultDelta: -FEE,
      quotaDelta: 0n,
    });
    const res = await attributeTransactionFee(client, TX_HASH, REGISTRY, undefined, {
      adapter: new ChallengeSponsorAdapter(),
    });
    expect(res.classification).toBe("SPONSORED_UNRESOLVED");
    expect(res.feeBearer).toBe("UNRESOLVED");
    expect(res.evidenceConfidence).toBe("UNRESOLVED");
    expect(res.reasons).toContain("SAME_BLOCK_ACTIVITY_AMBIGUOUS");
  });

  it("still classifies accurately when transaction-specific evidence (QuotaReserved log) is present despite same-block siblings", async () => {
    const topics = encodeEventTopics({
      abi: CHALLENGE_SPONSOR_ABI,
      eventName: "QuotaReserved",
      args: { sender: SENDER, nonce: 5n },
    }) as Hex[];
    const data = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [330_000_000_000_000n, 19_670_000_000_000_000n],
    );
    const client = makeSameBlockClient({
      siblingTxs: [{ hash: SIBLING_HASH, from: SENDER, to: TARGET, payer: PAYER }],
      logs: [{ address: PAYER, topics, data, logIndex: "0x0" }],
    });
    const res = await attributeTransactionFee(client, TX_HASH, REGISTRY, undefined, {
      adapter: new ChallengeSponsorAdapter(),
    });
    expect(res.classification).toBe("SPONSORED_APP_REVERT");
    expect(res.feeBearer).toBe("SPONSOR_VAULT");
    expect(res.evidenceConfidence).toBe("CONFIRMED");
  });

  it("still classifies accurately when a nested callTracer trace frame is available despite same-block siblings", async () => {
    const client = makeSameBlockClient({
      siblingTxs: [{ hash: SIBLING_HASH, from: SENDER, to: TARGET, payer: PAYER }],
      traceResponse: {
        type: "CALL",
        to: TARGET,
        calls: [
          {
            type: "STATICCALL",
            to: PAYER,
            input: `${INTERFACE_IDS.ISPONSOR}${"00".repeat(32)}`,
            output: `0x${"0".repeat(63)}1`,
          },
        ],
      },
    });
    const res = await attributeTransactionFee(client, TX_HASH, REGISTRY, undefined, {
      adapter: new ChallengeSponsorAdapter(),
    });
    expect(res.classification).toBe("SPONSORED_APP_REVERT");
    expect(res.feeBearer).toBe("SPONSOR_VAULT");
    expect(res.evidenceConfidence).toBe("CONFIRMED");
    expect(res.sponsorDecisionSource).toBe("debug_trace");
  });

  it("does not infer sponsor approval from senderPaidZero alone when vault delta is unavailable", async () => {
    const client = makeSameBlockClient({ siblingTxs: [], senderDelta: 0n, quotaDelta: 0n });
    const ev = await collectAttributionEvidence(client, TX_HASH, {
      sponsorRegistry: REGISTRY,
      adapter: new ChallengeSponsorAdapter(),
    });
    const res = interpretAttributionEvidence({
      ...ev,
      payerVault: { before: null, after: null, scope: "block", error: "pruned" },
      policyQuota: { before: null, after: null, scope: "block" },
    });
    expect(res.classification).toBe("SPONSORED_UNRESOLVED");
    expect(res.feeBearer).toBe("UNRESOLVED");
  });

  it("fails closed to SPONSORED_UNRESOLVED when full block transactions are unavailable and no tx-specific evidence exists", async () => {
    const baseClient = makeSameBlockClient({
      siblingTxs: [],
      senderDelta: -FEE,
      vaultDelta: 0n,
      quotaDelta: 0n,
    });
    const noBlockTxsClient = {
      ...baseClient,
      request: vi.fn(async (args: { method: string }) => {
        if (args.method === "eth_getBlockByNumber") {
          throw new Error("block transactions pruned");
        }
        return (baseClient.request as ReturnType<typeof vi.fn>)(args);
      }),
    } as unknown as PublicClient;

    const res = await attributeTransactionFee(noBlockTxsClient, TX_HASH, REGISTRY, undefined, {
      adapter: new ChallengeSponsorAdapter(),
    });
    expect(res.classification).toBe("SPONSORED_UNRESOLVED");
    expect(res.feeBearer).toBe("UNRESOLVED");
    expect(res.evidenceConfidence).toBe("UNRESOLVED");
    expect(res.reasons).toContain("BLOCK_ACTIVITY_UNAVAILABLE");
  });

  it("still classifies with transaction-specific QuotaReserved log even when full block transactions are unavailable", async () => {
    const topics = encodeEventTopics({
      abi: CHALLENGE_SPONSOR_ABI,
      eventName: "QuotaReserved",
      args: { sender: SENDER, nonce: 5n },
    }) as Hex[];
    const data = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [330_000_000_000_000n, 19_670_000_000_000_000n],
    );
    const baseClient = makeSameBlockClient({
      siblingTxs: [],
      logs: [{ address: PAYER, topics, data, logIndex: "0x0" }],
    });
    const noBlockTxsClient = {
      ...baseClient,
      request: vi.fn(async (args: { method: string }) => {
        if (args.method === "eth_getBlockByNumber") {
          throw new Error("block transactions pruned");
        }
        return (baseClient.request as ReturnType<typeof vi.fn>)(args);
      }),
    } as unknown as PublicClient;

    const res = await attributeTransactionFee(noBlockTxsClient, TX_HASH, REGISTRY, undefined, {
      adapter: new ChallengeSponsorAdapter(),
    });
    expect(res.classification).toBe("SPONSORED_APP_REVERT");
    expect(res.feeBearer).toBe("SPONSOR_VAULT");
    expect(res.evidenceConfidence).toBe("CONFIRMED");
  });
});

describe("Fix 3 — Hardened trace parsing (sponsorWillPay + nested callTracer)", () => {
  const input = `${INTERFACE_IDS.ISPONSOR}${"00".repeat(32)}`;
  const TRUE32 = `0x${"0".repeat(63)}1`;
  const FALSE32 = `0x${"0".repeat(64)}`;

  it("parses custom top-level sponsorWillPay frames (true, false, reverted, non-canonical)", () => {
    expect(parseSponsorTrace({ sponsorWillPay: { to: PAYER, input, output: TRUE32 } }, PAYER)).toMatchObject({
      availability: "AVAILABLE",
      sponsorApproved: true,
      traceShape: "sponsorWillPay",
    });
    expect(parseSponsorTrace({ sponsorWillPay: { to: PAYER, input, output: FALSE32 } }, PAYER)).toMatchObject({
      availability: "AVAILABLE",
      sponsorApproved: false,
      traceShape: "sponsorWillPay",
    });
    expect(
      parseSponsorTrace({ sponsorWillPay: { to: PAYER, input, error: "execution reverted", revertReason: "NonZeroValue" } }, PAYER),
    ).toMatchObject({
      availability: "AVAILABLE",
      sponsorApproved: false,
      traceShape: "sponsorWillPay",
    });
    expect(parseSponsorTrace({ sponsorWillPay: { to: PAYER, input, output: "0x01" } }, PAYER)).toMatchObject({
      availability: "UNINTERPRETABLE",
      sponsorApproved: null,
    });
  });

  it("parses nested Geth callTracer frames for the payer willPay selector", () => {
    const nestedTrue: TraceResponse = {
      type: "CALL",
      to: TARGET,
      input: REFERENCE_APP_CALLDATA.runRevert,
      calls: [
        {
          type: "STATICCALL",
          to: PAYER,
          input,
          output: TRUE32,
        },
      ],
    };
    expect(parseSponsorTrace(nestedTrue, PAYER)).toMatchObject({
      availability: "AVAILABLE",
      sponsorApproved: true,
      traceShape: "callTracer",
    });

    const nestedReverted: TraceResponse = {
      type: "CALL",
      to: TARGET,
      calls: [
        {
          type: "CALL",
          to: PAYER,
          input,
          error: "execution reverted",
          revertReason: "InsufficientBudget",
        },
      ],
    };
    const rev = parseSponsorTrace(nestedReverted, PAYER);
    expect(rev).toMatchObject({
      availability: "AVAILABLE",
      sponsorApproved: false,
      traceShape: "callTracer",
    });
    expect(rev.detail).toContain("InsufficientBudget");
  });

  it("treats multiple matching callTracer willPay frames conservatively as INCOMPLETE (ambiguous)", () => {
    const ambiguous: TraceResponse = {
      type: "CALL",
      to: TARGET,
      calls: [
        { type: "CALL", to: PAYER, input, output: TRUE32 },
        { type: "CALL", to: PAYER, input, output: FALSE32 },
      ],
    };
    const res = parseSponsorTrace(ambiguous, PAYER);
    expect(res.availability).toBe("INCOMPLETE");
    expect(res.sponsorApproved).toBeNull();
    expect(res.detail).toContain("ambiguous");
  });

  it("handles missing frames, non-canonical outputs, and null payloads cleanly", () => {
    expect(parseSponsorTrace(null, PAYER)).toMatchObject({
      availability: "INCOMPLETE",
      sponsorApproved: null,
    });
    expect(parseSponsorTrace({ type: "CALL", to: TARGET, calls: [] }, PAYER)).toMatchObject({
      availability: "INCOMPLETE",
      sponsorApproved: null,
    });
    expect(
      parseSponsorTrace(
        { type: "CALL", calls: [{ type: "CALL", to: PAYER, input, output: `0x${"0".repeat(63)}2` }] },
        PAYER,
      ),
    ).toMatchObject({
      availability: "UNINTERPRETABLE",
      sponsorApproved: null,
    });
  });
});

describe("Fix 4 — Sender decline-gas reserve warning in preflight", () => {
  it("emits WARN (not silent PASS, not FAIL) when sender covers value but not worst-case decline gas", async () => {
    const client = makePreflightClient({ senderBalance: 100n }); // covers value=0n, below 300_000_000_000_000n decline gas
    const report = await runPreflightGuard({
      client,
      tx: makeTx({ value: 0n }),
      sender: SENDER,
    });
    const declineCheck = report.checks.find((c) => c.id === "sender_decline_gas");
    expect(declineCheck?.severity).toBe("WARN");
    expect(declineCheck?.details?.recommendedMinimumBalanceWei).toBe("300000000000000");
    expect(declineCheck?.details?.shortfallWei).toBe("299999999999900");
    expect(report.verdict).toBe("WARN");
    expect(report.verdict).not.toBe("BLOCK");
  });

  it("emits PASS when sender ordinary balance covers value + worst-case decline gas", async () => {
    const client = makePreflightClient({ senderBalance: 500_000_000_000_000n });
    const report = await runPreflightGuard({
      client,
      tx: makeTx({ value: 0n }),
      sender: SENDER,
    });
    const declineCheck = report.checks.find((c) => c.id === "sender_decline_gas");
    expect(declineCheck?.severity).toBe("PASS");
    expect(declineCheck?.details?.shortfallWei).toBe("0");
    expect(report.verdict).toBe("ALLOW");
  });

  it("does not block an otherwise valid sponsor-approved tx in guardedSend solely due to low sender decline-gas reserve", async () => {
    const client = makePreflightClient({ senderBalance: 0n });
    const res = await guardedSend({
      client,
      tx: makeTx({ value: 0n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(res.preflight.verdict).toBe("WARN");
    expect(res.broadcasted).toBe(true);
    expect(res.submission).toBe("ACCEPTED");
  });

  it("still blocks in guardedSend when a non-advisory WARN (pending nonce fallback) occurs alongside low sender balance", async () => {
    const client = makePreflightClient({ senderBalance: 0n, pendingUnsupported: true });
    const res = await guardedSend({
      client,
      tx: makeTx({ value: 0n }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(res.broadcasted).toBe(false);
    expect(res.status).toBe("blocked");
  });
});

describe("Fix 7 — Legacy broadcastState vs authoritative submission/inclusion/execution semantics", () => {
  it("pins the documented mapping across preflight block, explicit node reject, transport failure, accepted, and confirmed", async () => {
    // 1. Blocked preflight
    const blocked = await guardedSend({
      client: makePreflightClient({ bodyRevert: true }),
      tx: makeTx({ data: REFERENCE_APP_CALLDATA.runRevert }),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(blocked).toMatchObject({
      status: "blocked",
      broadcastState: "REJECTED",
      submission: "NOT_SUBMITTED",
      inclusion: "NOT_APPLICABLE",
      execution: "NOT_APPLICABLE",
    });

    // 2. Explicit post-sign node rejection (legacy broadcastState=UNKNOWN coexists with authoritative submission=REJECTED)
    const nodeRejected = await guardedSend({
      client: makePreflightClient({
        sendHandler: async (method) => {
          if (method === "eth_sendRawTransaction") {
            throw Object.assign(new Error("fee cap too low"), { code: -32000 });
          }
          return "0x61a8";
        },
      }),
      tx: makeTx(),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(nodeRejected).toMatchObject({
      status: "unconfirmed",
      broadcastState: "UNKNOWN",
      submission: "REJECTED",
      inclusion: "NOT_APPLICABLE",
      execution: "NOT_APPLICABLE",
    });

    // 3. Post-sign transport error
    const transportErr = await guardedSend({
      client: makePreflightClient({
        sendHandler: async (method) => {
          if (method === "eth_sendRawTransaction") throw new Error("ETIMEDOUT");
          return "0x61a8";
        },
      }),
      tx: makeTx(),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(transportErr).toMatchObject({
      status: "unconfirmed",
      broadcastState: "UNKNOWN",
      submission: "UNKNOWN",
      inclusion: "UNKNOWN",
      execution: "UNKNOWN",
    });

    // 4. Accepted without waiting
    const accepted = await guardedSend({
      client: makePreflightClient(),
      tx: makeTx(),
      senderPrivateKey: SENDER_KEY,
      waitForReceipt: false,
    });
    expect(accepted).toMatchObject({
      status: "broadcasted",
      broadcastState: "ACCEPTED",
      submission: "ACCEPTED",
      inclusion: "PENDING",
      execution: "UNKNOWN",
    });
  });
});
