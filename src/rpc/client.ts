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
