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

export type NonceSlotState = "IN_FLIGHT" | "COMMITTED" | "UNKNOWN";

export interface NonceSlotRecord {
  state: NonceSlotState;
  txHash?: Hex;
  updatedAt: number;
}

export interface NonceReservationResult {
  reserved: boolean;
  state?: NonceSlotState;
  txHash?: Hex;
  reason?: string;
}

/**
 * Coordinates `(sender, nonce)` slot reservations before broadcast so concurrent
 * or repeated `guardedSend` calls cannot race on the same nonce.
 *
 * Implementations in this package are **in-process only** (memory-backed, lost on
 * restart). Multi-process relayers MUST supply a custom `NonceCoordinator` backed
 * by external storage (e.g. Redis/Postgres lease) or serialize per-sender sends.
 */
export interface NonceCoordinator {
  /**
   * Atomically reserves `(sender, nonce)` before preflight/broadcast.
   * Returns `{ reserved: false, ... }` when the slot is already IN_FLIGHT,
   * COMMITTED (accepted by a node), or UNKNOWN (ambiguous send outcome).
   */
  tryReserve(sender: Address, nonce: bigint): NonceReservationResult;
  /**
   * Releases a slot when no transaction was accepted (e.g. preflight blocked,
   * explicit node rejection, or after the caller has verified non-inclusion).
   */
  release(sender: Address, nonce: bigint): void;
  /**
   * Transitions an active reservation to a sticky terminal/ambiguous state:
   * - `COMMITTED`: accepted by a node (do not reuse this nonce).
   * - `UNKNOWN`: send errored ambiguously (caller must verify `txHash` on-chain
   *   before explicitly calling `release`).
   */
  mark(
    sender: Address,
    nonce: bigint,
    state: "COMMITTED" | "UNKNOWN",
    txHash?: Hex,
  ): void;
  /** Inspects the current slot record for `(sender, nonce)`, if any. */
  inspect?(sender: Address, nonce: bigint): NonceSlotRecord | undefined;
}

/**
 * Thrown by `guardedSend` when `(sender, nonce)` is already reserved in-flight,
 * already committed, or locked in an `UNKNOWN` outcome awaiting on-chain verification.
 */
export class NonceReservationError extends Error {
  readonly code = "NONCE_SLOT_RESERVED" as const;
  constructor(
    readonly sender: Address,
    readonly nonce: bigint,
    readonly slotState: NonceSlotState,
    readonly existingTxHash?: Hex,
    detail?: string,
  ) {
    const hashSuffix = existingTxHash ? ` (txHash ${existingTxHash})` : "";
    const extra = detail ? ` — ${detail}` : "";
    super(
      `Nonce slot (${sender}, nonce=${nonce}) is already reserved in state ${slotState}${hashSuffix}${extra}`,
    );
    this.name = "NonceReservationError";
  }
}

/**
 * Memory-only in-process `NonceCoordinator` tracking exact `(sender, nonce)` slots.
 * Safe for single-process concurrency; multi-process relayers must coordinate externally.
 */
export class InProcessNonceCoordinator implements NonceCoordinator {
  private readonly slots = new Map<string, NonceSlotRecord>();

  private key(sender: Address, nonce: bigint): string {
    return `${sender.toLowerCase()}:${nonce.toString()}`;
  }

  tryReserve(sender: Address, nonce: bigint): NonceReservationResult {
    const k = this.key(sender, nonce);
    const existing = this.slots.get(k);
    if (existing) {
      const reason =
        existing.state === "IN_FLIGHT"
          ? "another guardedSend call is currently in-flight for this nonce"
          : existing.state === "COMMITTED"
            ? "a transaction with this nonce was already accepted by the node"
            : "a prior send attempt ended in UNKNOWN state — check txHash on-chain before releasing this nonce";
      return {
        reserved: false,
        state: existing.state,
        txHash: existing.txHash,
        reason,
      };
    }
    this.slots.set(k, { state: "IN_FLIGHT", updatedAt: Date.now() });
    return { reserved: true };
  }

  release(sender: Address, nonce: bigint): void {
    this.slots.delete(this.key(sender, nonce));
  }

  mark(
    sender: Address,
    nonce: bigint,
    state: "COMMITTED" | "UNKNOWN",
    txHash?: Hex,
  ): void {
    this.slots.set(this.key(sender, nonce), {
      state,
      txHash,
      updatedAt: Date.now(),
    });
  }

  inspect(sender: Address, nonce: bigint): NonceSlotRecord | undefined {
    return this.slots.get(this.key(sender, nonce));
  }

  /**
   * Prunes safely terminal `COMMITTED` slot records for `sender` whose nonce is
   * strictly below `confirmedNonce` (e.g. `latest` mined nonce on-chain).
   *
   * NEVER prunes `IN_FLIGHT` or `UNKNOWN` slots — those require explicit
   * completion or on-chain verification before release.
   *
   * Returns the number of pruned `COMMITTED` entries.
   */
  pruneCommittedBelow(sender: Address, confirmedNonce: bigint): number {
    const prefix = `${sender.toLowerCase()}:`;
    let pruned = 0;
    for (const [k, record] of this.slots.entries()) {
      if (!k.startsWith(prefix)) continue;
      if (record.state !== "COMMITTED") continue;
      const slotNonce = BigInt(k.slice(prefix.length));
      if (slotNonce < confirmedNonce) {
        this.slots.delete(k);
        pruned += 1;
      }
    }
    return pruned;
  }

  /** Clears all tracked slots for `sender` (or all senders if omitted). */
  clear(sender?: Address): void {
    if (!sender) {
      this.slots.clear();
      return;
    }
    const prefix = `${sender.toLowerCase()}:`;
    for (const k of this.slots.keys()) {
      if (k.startsWith(prefix)) this.slots.delete(k);
    }
  }
}

/**
 * In-process nonce reservation on top of {@link resolvePendingNonce}.
 * Concurrent callers in the same process receive distinct, monotonically
 * increasing nonces instead of all assuming the same pending nonce.
 * Also implements {@link NonceCoordinator} so it can be passed directly into
 * `guardedSend({ nonceCoordinator })`.
 *
 * Reservations are memory-only: they do not survive restarts and do not
 * coordinate across processes (callers needing multi-process safety must
 * serialize nonce allocation or provide an external `NonceCoordinator`).
 */
export class PendingNonceManager implements NonceCoordinator {
  private readonly reserved = new Map<string, number>();
  private readonly coordinator = new InProcessNonceCoordinator();

  constructor(private readonly client: PublicClient) {}

  /**
   * Returns the next usable nonce for `address` and reserves it in-process.
   *
   * Automatically prunes old `COMMITTED` slot records strictly below
   * `resolved.latestNonce` (never pruning `IN_FLIGHT` or `UNKNOWN` slots) and
   * skips any nonce currently occupied in the underlying reservation table
   * (`IN_FLIGHT`, `COMMITTED`, or `UNKNOWN`) so mixing `next()` with explicit
   * `tryReserve()` / `guardedSend()` calls never collides on the same nonce.
   */
  async next(address: Address): Promise<number> {
    const resolved = await resolvePendingNonce(this.client, address);
    this.coordinator.pruneCommittedBelow(address, BigInt(resolved.latestNonce));
    const key = address.toLowerCase();
    const previous = this.reserved.get(key);
    let nonce =
      previous === undefined
        ? resolved.nonce
        : Math.max(resolved.nonce, previous + 1);
    while (this.coordinator.inspect(address, BigInt(nonce)) !== undefined) {
      nonce += 1;
    }
    this.reserved.set(key, nonce);
    return nonce;
  }

  /** Highest nonce reserved so far for `address` in this process, if any. */
  lastReserved(address: Address): number | undefined {
    return this.reserved.get(address.toLowerCase());
  }

  tryReserve(sender: Address, nonce: bigint): NonceReservationResult {
    return this.coordinator.tryReserve(sender, nonce);
  }

  release(sender: Address, nonce: bigint): void {
    this.coordinator.release(sender, nonce);
  }

  mark(
    sender: Address,
    nonce: bigint,
    state: "COMMITTED" | "UNKNOWN",
    txHash?: Hex,
  ): void {
    this.coordinator.mark(sender, nonce, state, txHash);
    const key = sender.toLowerCase();
    const num = Number(nonce);
    if (Number.isSafeInteger(num)) {
      const prev = this.reserved.get(key);
      if (prev === undefined || num > prev) {
        this.reserved.set(key, num);
      }
    }
  }

  inspect(sender: Address, nonce: bigint): NonceSlotRecord | undefined {
    return this.coordinator.inspect(sender, nonce);
  }

  /**
   * Prunes `COMMITTED` slot records strictly below `confirmedNonce` for `sender`.
   * Never prunes `IN_FLIGHT` or `UNKNOWN` slots.
   */
  pruneCommittedBelow(sender: Address, confirmedNonce: bigint): number {
    return this.coordinator.pruneCommittedBelow(sender, confirmedNonce);
  }

  /** Drops in-process reservations for `address` (e.g. after a fatal send error). */
  clear(address: Address): void {
    this.reserved.delete(address.toLowerCase());
    this.coordinator.clear(address);
  }
}
