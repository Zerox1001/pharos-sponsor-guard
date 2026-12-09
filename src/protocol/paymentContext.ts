import { encodeFunctionData, type Address, type Hex } from "viem";
import { ISPONSOR_ABI } from "./abis.js";
import { INTERFACE_IDS, ZERO_ADDRESS } from "./constants.js";
import type { SponsoredTxUnsigned } from "./tx0x53.js";

export interface PaymentCall {
  to: Address;
  value: bigint;
  data: Hex;
}

/**
 * Exact 8-field PaymentContext struct passed to ISponsor.willPay(PaymentContext).
 */
export interface PaymentContext {
  chainId: bigint;
  sender: Address;
  nonce: bigint;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  calls: PaymentCall[];
  payerData: Hex;
}

/**
 * Derives the canonical 8-field PaymentContext from a 0x53 transaction and recovered sender.
 * Per spec: `calls` MUST contain exactly one element; destination is ZERO_ADDRESS for contract creation.
 */
export function buildPaymentContext(
  tx: SponsoredTxUnsigned,
  sender: Address,
): PaymentContext {
  return {
    chainId: tx.chainId,
    sender,
    nonce: tx.nonce,
    gasLimit: tx.gasLimit,
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    calls: [
      {
        to: tx.to ?? ZERO_ADDRESS,
        value: tx.value,
        data: tx.data,
      },
    ],
    payerData: tx.payerData,
  };
}

/**
 * ABI-encodes `willPay(PaymentContext)` calldata and verifies the selector matches 0x1e0cf379.
 */
export function encodeWillPayCalldata(ctx: PaymentContext): Hex {
  const calldata = encodeFunctionData({
    abi: ISPONSOR_ABI,
    functionName: "willPay",
    args: [ctx],
  });
  if (!calldata.toLowerCase().startsWith(INTERFACE_IDS.ISPONSOR)) {
    throw new Error(
      `Unexpected willPay selector: got ${calldata.slice(0, 10)}, expected ${INTERFACE_IDS.ISPONSOR}`,
    );
  }
  return calldata;
}

export interface WillPayReturnCheck {
  canonical: boolean;
  willing: boolean;
  reason?: string;
}

const CANONICAL_TRUE =
  "0x0000000000000000000000000000000000000000000000000000000000000001";
const CANONICAL_FALSE =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

/**
 * Strictly validates `willPay` return data per Pharos spec:
 * Authorization succeeds ONLY if the call returns the canonical 32-byte ABI encoding of `true`
 * (31 zero bytes followed by 0x01). Non-canonical or dirty-bit returns are rejected.
 */
export function decodeWillPayReturn(rawHex: Hex): WillPayReturnCheck {
  const normalized = rawHex.toLowerCase();
  if (normalized === CANONICAL_TRUE) {
    return { canonical: true, willing: true };
  }
  if (normalized === CANONICAL_FALSE) {
    return {
      canonical: true,
      willing: false,
      reason: "Sponsor contract explicitly returned false",
    };
  }
  if (normalized === "0x") {
    return {
      canonical: false,
      willing: false,
      reason: "Empty return data (expected 32-byte canonical bool)",
    };
  }
  const byteLen = (normalized.length - 2) / 2;
  return {
    canonical: false,
    willing: false,
    reason: `Non-canonical bool return (${byteLen} bytes: ${normalized.slice(0, 20)}...)`,
  };
}
