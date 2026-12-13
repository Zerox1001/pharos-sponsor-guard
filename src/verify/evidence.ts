import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Hex, PublicClient } from "viem";

// ── Block-pinned observations ───────────────────────────────────────────────

/** Identity of the block a set of observations is pinned to. Keyed `blockHash` so secret scanners recognise it. */
export interface BlockRef {
  number: bigint;
  blockHash: Hex | null;
  timestamp: bigint | null;
  baseFeePerGas: bigint | null;
}

/**
 * Reads the block identity so that later observations can be pinned to one
 * explicit block instead of several independent `latest` reads (which are not
 * guaranteed to share a chain state).
 */
export async function resolveBlock(
  client: PublicClient,
  block: "latest" | bigint,
): Promise<BlockRef> {
  const resolved =
    block === "latest"
      ? await client.getBlock({ blockTag: "latest" })
      : await client.getBlock({ blockNumber: block });
  return {
    number: resolved.number,
    blockHash: resolved.hash ?? null,
    timestamp: resolved.timestamp ?? null,
    baseFeePerGas: resolved.baseFeePerGas ?? null,
  };
}

export interface PinnedObservation<T> {
  /** Observed value, or null when the read failed. Never a zero placeholder. */
  value: T | null;
  block: BlockRef;
  available: boolean;
  error?: string;
}

/** Performs one read at an explicit block, recording where it was measured. */
export async function readAtBlock<T>(
  client: PublicClient,
  block: BlockRef,
  read: (blockNumber: bigint) => Promise<T>,
): Promise<PinnedObservation<T>> {
  try {
    return { value: await read(block.number), block, available: true };
  } catch (err) {
    return {
      value: null,
      block,
      available: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── Exact JSON encoding for fixtures ────────────────────────────────────────

const BIGINT_TAG = "$bigint";

/** Encodes bigint as `{"$bigint":"<decimal>"}` and sorts object keys, so the result is exact and stable. */
export function encodeJson(value: unknown): unknown {
  if (typeof value === "bigint") return { [BIGINT_TAG]: value.toString() };
  if (Array.isArray(value)) return value.map(encodeJson);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, encodeJson(record[key])]),
    );
  }
  return value;
}

/** Inverse of {@link encodeJson}. */
export function decodeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeJson);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const tag = record[BIGINT_TAG];
    if (typeof tag === "string" && Object.keys(record).length === 1) {
      return BigInt(tag);
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, inner]) => [key, decodeJson(inner)]),
    );
  }
  return value;
}

// ── Recordable client (fixture capture) and fixture client (offline replay) ─

/** One client call with the exact response it produced — enough to replay it without a network. */
export interface RecordedCall {
  action: string;
  params: unknown;
  result?: unknown;
  error?: string;
  /** JSON-RPC error code and HTTP status of a failed call, when the node answered with an error. */
  rpcCode?: number;
  httpStatus?: number;
}

export interface ChainEvidenceFixture {
  schema: "pharos-sponsor-guard/chain-evidence/v1";
  capturedBy: string;
  capturedAt: string;
  network: string;
  chainId: number;
  rpcUrl: string;
  calls: RecordedCall[];
}

const CLIENT_ACTIONS = new Set([
  "request",
  "getBlock",
  "getBalance",
  "getTransactionCount",
  "readContract",
  "getChainId",
  "getCode",
  "call",
  "estimateGas",
]);

/** Hex is case-insensitive: an address recorded in checksum case must replay for a lower-case caller. */
const foldHex = (value: unknown): unknown => {
  if (typeof value === "string") return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : value;
  if (Array.isArray(value)) return value.map(foldHex);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, foldHex(v)]));
  }
  return value;
};

const callKey = (action: string, params: unknown): string =>
  `${action}\n${JSON.stringify(foldHex(params))}`;

/**
 * ABI fragments are code, not evidence: they are dropped from recorded call
 * parameters (and from the lookup key) so a fixture stays small and readable.
 */
function callParams(action: string, args: unknown): unknown {
  if (args && typeof args === "object" && "abi" in (args as object)) {
    const { abi: _abi, ...rest } = args as Record<string, unknown>;
    return encodeJson(rest) ?? null;
  }
  return encodeJson(args) ?? null;
}

/**
 * Blocks are stored by identity only (the fields any consumer of this fixture
 * reads). The hash is keyed `blockHash` so secret scanners recognise it.
 */
function blockIdentity(value: unknown): unknown {
  const block = value as {
    number?: unknown;
    hash?: unknown;
    timestamp?: unknown;
    baseFeePerGas?: unknown;
  };
  return encodeJson({
    blockNumber: block?.number,
    blockHash: block?.hash,
    blockTimestamp: block?.timestamp,
    baseFeePerGas: block?.baseFeePerGas,
  });
}

/** Restores the client's block shape from a recorded identity. */
function blockFromIdentity(value: unknown): unknown {
  const block = value as { blockNumber?: unknown; blockHash?: unknown; blockTimestamp?: unknown } | null;
  const { blockNumber, blockHash, blockTimestamp, ...rest } = block ?? {};  return { number: blockNumber, hash: blockHash, timestamp: blockTimestamp, ...rest };
}

function rpcErrorShape(err: unknown): { rpcCode?: number; httpStatus?: number } {
  let rpcCode: number | undefined;
  let httpStatus: number | undefined;
  for (
    let e = err;
    e && typeof e === "object";
    e = (e as { cause?: unknown }).cause
  ) {
    const record = e as { code?: unknown; status?: unknown };
    rpcCode ??= typeof record.code === "number" ? record.code : undefined;
    httpStatus ??= typeof record.status === "number" ? record.status : undefined;
  }
  return { ...(rpcCode !== undefined ? { rpcCode } : {}), ...(httpStatus !== undefined ? { httpStatus } : {}) };
}

/**
 * Wraps a client so every read passes through unchanged while being recorded
 * as an exact, JSON-safe call. Used once to capture a version-controlled
 * evidence fixture; it adds no requests and performs no writes onchain.
 */
export function createRecordingClient(client: PublicClient): {
  client: PublicClient;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const recorded = new Proxy(client, {
    get(target, prop, receiver) {
      if (typeof prop !== "string" || !CLIENT_ACTIONS.has(prop)) {
        return Reflect.get(target, prop, receiver);
      }
      return async (args?: unknown) => {
        const params = callParams(prop, args);
        try {
          const result = await (
            target as unknown as Record<string, (a: unknown) => Promise<unknown>>
          )[prop]!(args);
          calls.push({
            action: prop,
            params,
            result: prop === "getBlock" ? blockIdentity(result) : encodeJson(result),
          });
          return result;
        } catch (err) {
          // Record the concise detail so a replayed error reads exactly like the live one.
          const head = err as { details?: string; shortMessage?: string; message?: string } | null;
          calls.push({
            action: prop,
            params,
            error: head?.details || head?.shortMessage || errorText(err),
            ...rpcErrorShape(err),
          });
          throw err;
        }
      };
    },
  });
  return { client: recorded as PublicClient, calls };
}

/**
 * A keyless, network-free client that answers exactly the calls recorded in a
 * chain-evidence fixture and throws for anything else — so offline replay runs
 * the same collection code as the online verifier without touching a network.
 */
export function createFixtureClient(calls: readonly RecordedCall[]): PublicClient {
  const index = new Map(calls.map((c) => [callKey(c.action, c.params), c]));
  const invoke = async (action: string, args?: unknown): Promise<unknown> => {
    const call = index.get(callKey(action, callParams(action, args)));
    if (!call) {
      throw new Error(
        `offline evidence fixture has no recorded response for ${action}(${JSON.stringify(callParams(action, args))})`,
      );
    }
    if (call.error !== undefined) {
      const err = new Error(call.error) as Error & { code?: number; status?: number };
      if (call.rpcCode !== undefined) err.code = call.rpcCode;
      if (call.httpStatus !== undefined) err.status = call.httpStatus;
      throw err;
    }
    return decodeJson(call.action === "getBlock" ? blockFromIdentity(call.result) : call.result);
  };
  return new Proxy({} as PublicClient, {
    get: (_target, prop) => {
      // `then` must stay absent so the proxy is never mistaken for a thenable.
      if (typeof prop !== "string" || prop === "then") return undefined;
      return (args?: unknown) => invoke(prop, args);
    },
  });
}

// ── Checksums ──────────────────────────────────────────────────────────────

export interface ChecksumEntry {
  sha256: string;
  path: string;
}

/**
 * SHA-256 over CRLF→LF-normalized content, so a value holds on any OS and for
 * any git `autocrlf` setting. Text files only.
 */
export async function sha256Normalized(path: string): Promise<string> {
  const raw = await readFile(path, "utf8");
  return createHash("sha256")
    .update(Buffer.from(raw.split("\r\n").join("\n"), "utf8"))
    .digest("hex");
}

/** Parses `<sha256>  <path>` lines; blank lines and `#` comments are ignored. */
export function parseChecksums(content: string): ChecksumEntry[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => {
      const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
      if (!match) throw new Error(`Malformed checksum line: ${line}`);
      return { sha256: match[1]!.toLowerCase(), path: match[2]!.trim() };
    });
}
