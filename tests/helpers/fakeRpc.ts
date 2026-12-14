/**
 * In-process JSON-RPC server for tests. Answers from the recorded chain-evidence
 * fixture, simulates the ChallengeSponsor policy for preflight calls, refuses
 * traces the way the public RPC does (HTTP 403), and NEVER accepts a
 * transaction — so a test can assert that nothing was broadcast.
 */
import { createServer, type Server } from "node:http";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  type Abi,
  type Hex,
} from "viem";
import {
  BASE_SPONSOR_ABI,
  CHALLENGE_DECISION_NAMES,
  CHALLENGE_SPONSOR_ABI,
  ISPONSOR_ABI,
  REFERENCE_APP_ABI,
  SPONSOR_REGISTRY_ABI,
} from "../../src/protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
} from "../../src/protocol/constants.js";
import type { ChainEvidenceFixture } from "../../src/verify/evidence.js";

const q = (n: bigint): string => `0x${n.toString(16)}`;
const word = (n: bigint): string => `0x${n.toString(16).padStart(64, "0")}`;
const ZERO32 = `0x${"00".repeat(32)}`;
const lower = (v: string | undefined | null): string => (v ?? "").toLowerCase();

type PolicyCtx = {
  sender: string;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  calls: Array<{ to: string; value: bigint; data: string }>;
};

class RpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly httpStatus = 200,
    public readonly data?: string,
  ) {
    super(message);
  }
}

export interface FakeRpc {
  url: string;
  /** Methods called, in order. */
  calls: string[];
  close: () => Promise<void>;
}

const selectorOf = (abi: Abi, functionName: string, args: unknown[]): string =>
  encodeFunctionData({ abi, functionName, args: args as never[] }).slice(0, 10);

/** ChallengeSponsor policy as described by the starter kit: one call to the allowed target/selector, zero value, enough budget. */
function sponsorDecision(ctx: PolicyCtx, budgetOf: (sender: string) => bigint): { name: string; reserve: bigint; remaining: bigint } {
  const remaining = budgetOf(lower(ctx.sender));
  const [call] = ctx.calls;
  const reserve = ctx.gasLimit * ctx.maxFeePerGas;
  let name = "Approved";
  if (ctx.calls.length !== 1) name = "NotSingleCall";
  else if (lower(call.to) !== lower(ATLANTIC_CONTRACTS.referenceApp)) name = "WrongTarget";
  else if (call.value !== 0n) name = "NonZeroValue";
  else if (lower(call.data).slice(0, 10) !== REFERENCE_APP_CALLDATA.allowedSelector) name = "WrongSelector";
  else if (ctx.gasLimit > 300_000n) name = "GasLimitTooHigh";
  else if (remaining < reserve) name = "InsufficientBudget";
  return { name, reserve: name === "Approved" ? reserve : 0n, remaining };
}

export async function startFakeRpc(
  fixture: ChainEvidenceFixture,
  options: { latestBlock?: bigint; declineAll?: boolean; chainId?: number; dropSend?: boolean } = {},
): Promise<FakeRpc> {
  const num = (tag: unknown): bigint | null =>
    typeof tag === "string" && tag.startsWith("0x") ? BigInt(tag) : null;

  // Index the recorded evidence.
  const blocks = new Map<string, { hash: string; timestamp: bigint; baseFee: bigint }>();
  const balances = new Map<string, bigint>();
  const quota = new Map<string, bigint>();
  const vault = new Map<string, bigint>();
  const nonces = new Map<string, number>();
  const txs = new Map<string, unknown>();
  const receipts = new Map<string, unknown>();
  const blockTxs = new Map<string, unknown[]>();
  let highest = 0n;
  for (const c of fixture.calls) {
    const p = c.params as Record<string, unknown> | null;
    if (c.action === "getBlock" && c.result) {
      const r = c.result as { blockNumber: { $bigint: string }; blockHash: string; blockTimestamp: { $bigint: string }; baseFeePerGas: { $bigint: string } };
      const n = BigInt(r.blockNumber.$bigint);
      blocks.set(q(n), { hash: r.blockHash, timestamp: BigInt(r.blockTimestamp.$bigint), baseFee: BigInt(r.baseFeePerGas.$bigint) });
      if (n > highest) highest = n;
    } else if (c.action === "getBalance" && c.result) {
      balances.set(`${lower(p?.address as string)}/${q(BigInt((p?.blockNumber as { $bigint: string }).$bigint))}`, BigInt((c.result as { $bigint: string }).$bigint));
    } else if (c.action === "getTransactionCount" && c.result) {
      nonces.set(
        `${lower(p?.address as string)}/${q(BigInt((p?.blockNumber as { $bigint: string }).$bigint))}`,
        c.result as number,
      );
    } else if (c.action === "readContract" && c.result) {
      const block = q(BigInt((p?.blockNumber as { $bigint: string }).$bigint));
      if (p?.functionName === "remainingBudgetWei") {
        quota.set(`${lower((p.args as string[])[0])}/${block}`, BigInt((c.result as { $bigint: string }).$bigint));
      } else if (p?.functionName === "lockedBalanceOf") {
        vault.set(block, BigInt((c.result as { $bigint: string }).$bigint));
      }
    } else if (c.action === "request" && c.result && p?.method === "eth_getTransactionByHash") {
      txs.set(lower((p.params as string[])[0]), c.result);
    } else if (c.action === "request" && c.result && p?.method === "eth_getTransactionReceipt") {
      receipts.set(lower((p.params as string[])[0]), c.result);
    } else if (c.action === "request" && c.result && p?.method === "eth_getBlockByNumber") {
      const blockHex = lower((p.params as string[])[0]);
      const tlist = (c.result as { transactions?: unknown[] }).transactions;
      if (Array.isArray(tlist)) blockTxs.set(blockHex, tlist);
    }
  }
  const latest = options.latestBlock ?? highest + 20n;
  const latestBlock = { hash: `0x${"ab".repeat(32)}`, timestamp: 1796903000n, baseFee: 1_000_000_000n };

  const A = "0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf".toLowerCase();
  const B = "0x795F5Bb699f7248D5ADb818b152543be7ECceb2b".toLowerCase();
  const C = "0xEfE928df91bd730b25C065bcf1cC533E25CE11b2".toLowerCase();
  // Current (post-run) state for reads at blocks the fixture does not cover.
  const budgetNow = new Map<string, bigint>([
    [A, 18_020_000_000_000_000n],
    [B, 9_010_000_000_000_000n],
    [C, 0n],
  ]);
  const balanceNow = new Map<string, bigint>([
    [A, 19_805_846_000_000_000n],
    [B, 19_979_000_000_000_000n],
    [C, 19_892_060_000_000_000n],
  ]);
  const vaultNow = 409_997_533_838_000_000_000n;

  const blockOf = (tag: unknown): bigint => (num(tag) ?? latest);
  const budgetOf = (sender: string, tag?: unknown): bigint =>
    quota.get(`${sender}/${q(blockOf(tag))}`) ?? budgetNow.get(sender) ?? 0n;

  const blockJson = (n: bigint, fullTxs = false) => {
    const known = blocks.get(q(n));
    return {
      parentHash: ZERO32,
      sha3Uncles: ZERO32,
      miner: "0x0000000000000000000000000000000000000000",
      stateRoot: ZERO32,
      transactionsRoot: ZERO32,
      receiptsRoot: ZERO32,
      logsBloom: `0x${"00".repeat(256)}`,
      difficulty: "0x0",
      number: q(n),
      gasLimit: "0x1c9c380",
      gasUsed: "0x0",
      timestamp: q(known?.timestamp ?? latestBlock.timestamp),
      extraData: "0x",
      mixHash: ZERO32,
      nonce: "0x0000000000000000",
      baseFeePerGas: q(known?.baseFee ?? latestBlock.baseFee),
      transactions: fullTxs ? (blockTxs.get(q(n)) ?? []) : [],
      hash: known?.hash ?? (n === latest ? latestBlock.hash : ZERO32),
    };
  };

  const SEL = {
    willPay: selectorOf(ISPONSOR_ABI as unknown as Abi, "willPay", [
      { chainId: 1n, sender: A, nonce: 0n, gasLimit: 0n, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, calls: [], payerData: "0x" },
    ]),
    checkPayment: selectorOf(CHALLENGE_SPONSOR_ABI as unknown as Abi, "checkPayment", [
      { chainId: 1n, sender: A, nonce: 0n, gasLimit: 0n, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, calls: [], payerData: "0x" },
    ]),
    remainingBudgetWei: selectorOf(CHALLENGE_SPONSOR_ABI as unknown as Abi, "remainingBudgetWei", ["0x0000000000000000000000000000000000000000"]),
    granted: selectorOf(CHALLENGE_SPONSOR_ABI as unknown as Abi, "granted", ["0x0000000000000000000000000000000000000000"]),
    paused: selectorOf(CHALLENGE_SPONSOR_ABI as unknown as Abi, "paused", []),
    run: selectorOf(REFERENCE_APP_ABI as unknown as Abi, "run", [0n]),
    lockedBalanceOf: selectorOf(SPONSOR_REGISTRY_ABI as unknown as Abi, "lockedBalanceOf", ["0x0000000000000000000000000000000000000000"]),
    maxGasPriceOf: selectorOf(SPONSOR_REGISTRY_ABI as unknown as Abi, "maxGasPriceOf", ["0x0000000000000000000000000000000000000000"]),
    withdrawalOf: selectorOf(SPONSOR_REGISTRY_ABI as unknown as Abi, "withdrawalOf", ["0x0000000000000000000000000000000000000000"]),
    registryPaused: selectorOf(SPONSOR_REGISTRY_ABI as unknown as Abi, "paused", []),
    cfg: selectorOf(SPONSOR_REGISTRY_ABI as unknown as Abi, "cfg", []),
    owner: selectorOf(BASE_SPONSOR_ABI as unknown as Abi, "owner", []),
  };

  const decodeCtx = (data: string): PolicyCtx => {
    // willPay and checkPayment both take the PaymentContext as their first argument.
    const { args } = decodeFunctionData({ abi: CHALLENGE_SPONSOR_ABI as unknown as Abi, data: data as Hex });
    return args[0] as unknown as PolicyCtx;
  };

  const callResult = (to: string, data: string, tag: unknown): string => {
    const target = lower(to);
    const selector = lower(data).slice(0, 10);
    if (target === lower(ATLANTIC_CONTRACTS.referenceApp)) {
      if (selector === SEL.run) {
        const { args } = decodeFunctionData({ abi: REFERENCE_APP_ABI as unknown as Abi, functionName: "run", data: data as Hex });
        if ((args[0] as bigint) === 0n) {
          throw new RpcError(-32000, "execution reverted", 200, encodeErrorResult({ abi: REFERENCE_APP_ABI as unknown as Abi, errorName: "ZeroInput" }));
        }
        return word(1n);
      }
      return word(1n);
    }
    if (target === lower(ATLANTIC_CONTRACTS.challengeSponsor)) {
      if (selector === SEL.willPay || selector === SEL.checkPayment) {
        const decision = sponsorDecision(decodeCtx(data), (s) => budgetOf(s, tag));
        if (options.declineAll && decision.name === "Approved") decision.name = "InsufficientBudget";
        if (selector === SEL.willPay) return word(decision.name === "Approved" ? 1n : 0n);
        return encodeAbiParameters([{ type: "uint8" }, { type: "uint256" }, { type: "uint256" }], [
          BigInt(CHALLENGE_DECISION_NAMES.indexOf(decision.name as (typeof CHALLENGE_DECISION_NAMES)[number])),
          decision.reserve,
          decision.remaining,
        ]);
      }
      if (selector === SEL.remainingBudgetWei) {
        const { args } = decodeFunctionData({ abi: CHALLENGE_SPONSOR_ABI as unknown as Abi, functionName: "remainingBudgetWei", data: data as Hex });
        return word(budgetOf(lower(args[0] as string), tag));
      }
      if (selector === SEL.granted) {
        const { args } = decodeFunctionData({ abi: CHALLENGE_SPONSOR_ABI as unknown as Abi, functionName: "granted", data: data as Hex });
        return word(budgetNow.has(lower(args[0] as string)) ? 1n : 0n);
      }
      if (selector === SEL.paused) return word(0n);
      return word(300_000n);
    }
    if (target === lower(ATLANTIC_CONTRACTS.sponsorRegistry)) {
      if (selector === SEL.lockedBalanceOf) {
        const recorded = tag !== undefined ? vault.get(q(blockOf(tag))) : undefined;
        return word(recorded ?? vaultNow);
      }
      if (selector === SEL.maxGasPriceOf) return word(20_000_000_000n);
      if (selector === SEL.withdrawalOf) return word(0n) + word(0n).slice(2);
      if (selector === SEL.registryPaused) return word(0n);
      if (selector === SEL.cfg) return word(BigInt(ATLANTIC_CONTRACTS.chainConfig));
    }
    if (selector === SEL.owner) return word(BigInt("0x281bB93bCC7D529d792aC557F4FE3f36813F2dD7"));
    throw new RpcError(-32601, `fake RPC has no handler for call to ${to} (${selector})`);
  };

  const handle = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case "eth_chainId":
        return q(BigInt(options.chainId ?? PHAROS_ATLANTIC.chainId));
      case "eth_blockNumber":
        return q(latest);
      case "eth_getBlockByNumber":
        return blockJson(blockOf(params[0]), params[1] === true);
      case "eth_getBalance": {
        const key = `${lower(params[0] as string)}/${q(blockOf(params[1]))}`;
        const recorded = balances.get(key);
        if (recorded !== undefined) return q(recorded);
        return q(balanceNow.get(lower(params[0] as string)) ?? 20_000_000_000_000_000n);
      }
      case "eth_getTransactionCount":
        return q(BigInt(nonces.get(`${lower(params[0] as string)}/${q(blockOf(params[1]))}`) ?? 5));
      case "eth_getCode": {
        const address = lower(params[0] as string);
        const contract = [
          lower(ATLANTIC_CONTRACTS.challengeSponsor),
          lower(ATLANTIC_CONTRACTS.referenceApp),
          lower(ATLANTIC_CONTRACTS.sponsorRegistry),
          lower(ATLANTIC_CONTRACTS.targetedSponsor),
          lower(ATLANTIC_CONTRACTS.faucetSponsor),
        ];
        return contract.includes(address) ? "0x60806040" : "0x";
      }
      case "eth_call": {
        const request = params[0] as { to: string; data: string };
        return callResult(request.to, request.data, params[1]);
      }
      case "eth_estimateGas":
        return q(25_000n);
      case "eth_getTransactionByHash":
        return txs.get(lower(params[0] as string)) ?? null;
      case "eth_getTransactionReceipt":
        return receipts.get(lower(params[0] as string)) ?? null;
      case "eth_sendRawTransaction":
        // A test RPC must never accept a transaction.
        throw new RpcError(-32000, "fake RPC never accepts transactions", 403);
      case "debug_traceTransaction":
        // Same shape and same message as the public endpoint: HTTP 403 with a JSON-RPC error.
        throw new RpcError(-32012, 'Method "debug_traceTransaction" is not available on this public endpoint.', 403);
      default:
        throw new RpcError(-32601, `the method ${method} does not exist / is not available`, 400);
    }
  };

  const calls: string[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const reply = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      let id: number | null = null;
      let method = "";
      if (options.dropSend && body.includes('"eth_sendRawTransaction"')) {
        // Drop the connection: the client sees a transport failure with no answer from the node.
        calls.push("eth_sendRawTransaction");
        req.socket.destroy();
        return;
      }
      try {
        const parsed = JSON.parse(body) as { id: number; method: string; params: unknown[] };
        id = parsed.id;
        method = parsed.method;
        calls.push(method);
        const result = handle(method, parsed.params ?? []);
        reply(200, { jsonrpc: "2.0", id, result });
      } catch (err) {
        const e =
          err instanceof RpcError
            ? err
            : new RpcError(-32000, err instanceof Error ? err.message : String(err));
        reply(e.httpStatus, {
          jsonrpc: "2.0",
          id,
          error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) },
        });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
