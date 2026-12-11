import {
  createPublicClient,
  defineChain,
  http,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { PHAROS_ATLANTIC } from "../protocol/constants.js";

export const pharosAtlanticChain: Chain = defineChain({
  id: Number(PHAROS_ATLANTIC.chainId),
  name: PHAROS_ATLANTIC.name,
  nativeCurrency: {
    name: PHAROS_ATLANTIC.nativeSymbol,
    symbol: PHAROS_ATLANTIC.nativeSymbol,
    decimals: PHAROS_ATLANTIC.nativeDecimals,
  },
  rpcUrls: {
    default: { http: [PHAROS_ATLANTIC.publicRpcUrl] },
  },
  blockExplorers: {
    default: {
      name: "PharosScan Atlantic",
      url: PHAROS_ATLANTIC.explorerUrl,
    },
  },
  testnet: true,
});

export function createPharosClient(rpcUrl?: string): PublicClient {
  const url =
    rpcUrl || process.env.PHAROS_RPC_URL || PHAROS_ATLANTIC.publicRpcUrl;
  return createPublicClient({
    chain: pharosAtlanticChain,
    transport: http(url, {
      retryCount: 3,
      retryDelay: 600,
      timeout: 20_000,
    }),
  });
}

/**
 * Raw JSON-RPC transaction shape preserving 0x53-specific fields (`payer`, `payerData`)
 * that standard EIP-1559 decoders may omit.
 */
export interface RawRpcTransaction {
  hash: Hex;
  type: Hex;
  from: Address;
  to: Address | null;
  nonce: Hex;
  value: Hex;
  gas: Hex;
  gasPrice?: Hex;
  maxFeePerGas?: Hex;
  maxPriorityFeePerGas?: Hex;
  input: Hex;
  blockNumber: Hex | null;
  blockHash: Hex | null;
  transactionIndex: Hex | null;
  payer?: Address;
  payerData?: Hex;
  payer_data?: Hex;
}

export interface RawRpcReceipt {
  transactionHash: Hex;
  type: Hex;
  status: Hex;
  from: Address;
  to: Address | null;
  blockNumber: Hex;
  blockHash: Hex;
  transactionIndex: Hex;
  gasUsed: Hex;
  cumulativeGasUsed: Hex;
  effectiveGasPrice: Hex;
  logs: Array<{
    address: Address;
    topics: Hex[];
    data: Hex;
    logIndex: Hex;
  }>;
}

export async function getRawTransactionByHash(
  client: PublicClient,
  txHash: Hex,
): Promise<RawRpcTransaction | null> {
  return (await client.request({
    method: "eth_getTransactionByHash",
    params: [txHash],
  } as never)) as RawRpcTransaction | null;
}

export async function getRawTransactionReceipt(
  client: PublicClient,
  txHash: Hex,
): Promise<RawRpcReceipt | null> {
  return (await client.request({
    method: "eth_getTransactionReceipt",
    params: [txHash],
  } as never)) as RawRpcReceipt | null;
}

export async function sendRawSponsoredTx(
  client: PublicClient,
  rawHex: Hex,
): Promise<Hex> {
  return (await client.request({
    method: "eth_sendRawTransaction",
    params: [rawHex],
  } as never)) as Hex;
}

export async function waitForRawReceipt(
  client: PublicClient,
  txHash: Hex,
  timeoutMs = 45_000,
  pollIntervalMs = 1_500,
): Promise<RawRpcReceipt | null> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  let sawResponse = false;
  while (Date.now() < deadline) {
    try {
      const receipt = await getRawTransactionReceipt(client, txHash);
      sawResponse = true;
      if (receipt) return receipt;
    } catch (err) {
      // Transient RPC errors (timeouts, socket resets, rate limits) must not
      // abort the wait early — a mined tx would otherwise look unconfirmed.
      lastError = err;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, remaining)));
  }
  // Never got a single successful response: surface the transport error
  // instead of falsely reporting "pending, no receipt yet".
  if (!sawResponse && lastError) throw lastError;
  return null;
}

// ── Pending-nonce resolution & in-process reservation ───────────────────────

export interface PendingNonceResolution {
  /** Effective next nonce to use (pending when supported, else latest). */
  nonce: number;
  /** Latest *mined* nonce (expected next nonce). */
  latestNonce: number;
  /** Pending nonce when the RPC supports the `pending` block tag, else null. */
  pendingNonce: number | null;
  /** Which source `nonce` came from. Fallback is always explicit, never silent. */
  source: "pending" | "latest";
  pendingSupported: boolean;
}

/**
 * Resolves the next usable nonce for `address`:
 * - prefers the `pending` block tag (accounts for queued mempool txs),
 * - falls back to `latest` ONLY when the RPC rejects/does not support
 *   `pending`, and reports that via `source`/`pendingSupported` so callers
 *   can surface a diagnostic instead of silently assuming.
 * Throws only if even the `latest` lookup fails.
 */
export async function resolvePendingNonce(
  client: PublicClient,
  address: Address,
): Promise<PendingNonceResolution> {
  const latestNonce = await client.getTransactionCount({
    address,
    blockTag: "latest",
  });
  try {
    const pendingNonce = await client.getTransactionCount({
      address,
      blockTag: "pending",
    });
    return {
      nonce: pendingNonce,
      latestNonce,
      pendingNonce,
      source: "pending",
      pendingSupported: true,
    };
  } catch {
    return {
      nonce: latestNonce,
      latestNonce,
      pendingNonce: null,
      source: "latest",
      pendingSupported: false,
    };
  }
}

/**
 * In-process nonce reservation on top of {@link resolvePendingNonce}.
 * Concurrent callers in the same process receive distinct, monotonically
 * increasing nonces instead of all assuming the same pending nonce.
 * Reservations are memory-only: they do not survive restarts and do not
 * coordinate across processes (callers needing multi-process safety must
 * serialize nonce allocation themselves).
 */
export class PendingNonceManager {
  private readonly reserved = new Map<string, number>();

  constructor(private readonly client: PublicClient) {}

  /** Returns the next nonce for `address` and reserves it in-process. */
  async next(address: Address): Promise<number> {
    const resolved = await resolvePendingNonce(this.client, address);
    const key = address.toLowerCase();
    const previous = this.reserved.get(key);
    const nonce =
      previous === undefined
        ? resolved.nonce
        : Math.max(resolved.nonce, previous + 1);
    this.reserved.set(key, nonce);
    return nonce;
  }

  /** Highest nonce reserved so far for `address` in this process, if any. */
  lastReserved(address: Address): number | undefined {
    return this.reserved.get(address.toLowerCase());
  }

  /** Drops in-process reservations for `address` (e.g. after a fatal send error). */
  clear(address: Address): void {
    this.reserved.delete(address.toLowerCase());
  }
}
