import {
  concatHex,
  fromRlp,
  getAddress,
  hexToBigInt,
  hexToBytes,
  keccak256,
  numberToHex,
  padHex,
  recoverAddress,
  toRlp,
  type Address,
  type Hex,
} from "viem";
import { sign } from "viem/accounts";

type RlpTree = Hex | RlpTree[];
import {
  MAX_UINT256,
  MAX_UINT64,
  PAYER_AUTHORIZATION_MAGIC_HEX,
  SECP256K1_HALF_N,
  SECP256K1_N,
  SPONSORED_TX_TYPE,
  SPONSORED_TX_TYPE_HEX,
  ZERO_ADDRESS,
} from "./constants.js";

export interface AccessListItem {
  address: Address;
  storageKeys: Hex[];
}

export interface SponsoredTxUnsigned {
  chainId: bigint;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gasLimit: bigint;
  /** Target contract/EOA address, or `null` for contract creation. */
  to: Address | null;
  value: bigint;
  data: Hex;
  accessList: AccessListItem[];
  /** Non-zero 20-byte address whose SponsorRegistry vault funds gas. */
  payer: Address;
  /** 65-byte r||s||y_parity for EOA payer, or arbitrary bytes for contract payer. */
  payerData: Hex;
}

export interface SponsoredTxSigned extends SponsoredTxUnsigned {
  yParity: 0 | 1;
  r: bigint;
  s: bigint;
}

/**
 * Minimal canonical RLP scalar encoding for non-negative bigint:
 * 0n -> "0x" (empty byte string), positive -> minimal big-endian bytes with no leading zero byte.
 */
function bigintToRlpHex(value: bigint): Hex {
  if (value < 0n) {
    throw new Error(`RLP scalar cannot be negative: ${value}`);
  }
  if (value === 0n) {
    return "0x";
  }
  const hex = value.toString(16);
  return `0x${hex.length % 2 === 1 ? "0" + hex : hex}`;
}

function rlpHexToBigint(hex: Hex): bigint {
  if (hex === "0x") return 0n;
  // Reject non-minimal leading zero bytes per canonical RLP rules (incl. single 0x00)
  if (hex.length >= 4 && hex.startsWith("0x00")) {
    throw new Error(`Non-canonical RLP integer encoding: ${hex}`);
  }
  return hexToBigInt(hex);
}

function encodeAccessList(accessList: AccessListItem[]): RlpTree[] {
  return accessList.map((entry) => [
    entry.address.toLowerCase() as Hex,
    entry.storageKeys.map((k) => k.toLowerCase() as Hex),
  ]);
}

function decodeAccessList(raw: RlpTree): AccessListItem[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid accessList: expected RLP list");
  }
  return raw.map((item) => {
    if (!Array.isArray(item) || item.length !== 2) {
      throw new Error("Invalid accessList tuple");
    }
    const [addr, keys] = item;
    if (typeof addr !== "string" || !Array.isArray(keys)) {
      throw new Error("Invalid accessList item types");
    }
    return {
      address: getAddress(addr),
      storageKeys: keys.map((k) => {
        if (typeof k !== "string") throw new Error("Invalid storage key");
        return k as Hex;
      }),
    };
  });
}

/**
 * Validates field bounds and invariants required by the 0x53 specification.
 */
export function validateSponsoredTxFields(tx: SponsoredTxUnsigned): string[] {
  const errors: string[] = [];

  if (tx.chainId < 0n || tx.chainId > MAX_UINT64) {
    errors.push(`chainId out of uint64 bounds: ${tx.chainId}`);
  }
  if (tx.nonce < 0n || tx.nonce > MAX_UINT64) {
    errors.push(`nonce out of uint64 bounds: ${tx.nonce}`);
  }
  if (tx.maxPriorityFeePerGas < 0n || tx.maxPriorityFeePerGas > MAX_UINT64) {
    errors.push(
      `maxPriorityFeePerGas out of uint64 bounds: ${tx.maxPriorityFeePerGas}`,
    );
  }
  if (tx.maxFeePerGas < 0n || tx.maxFeePerGas > MAX_UINT64) {
    errors.push(`maxFeePerGas out of uint64 bounds: ${tx.maxFeePerGas}`);
  }
  if (tx.gasLimit < 0n || tx.gasLimit > MAX_UINT64) {
    errors.push(`gasLimit out of uint64 bounds: ${tx.gasLimit}`);
  }
  if (tx.maxFeePerGas < tx.maxPriorityFeePerGas) {
    errors.push(
      `maxFeePerGas (${tx.maxFeePerGas}) < maxPriorityFeePerGas (${tx.maxPriorityFeePerGas})`,
    );
  }
  if (tx.value < 0n || tx.value > MAX_UINT256) {
    errors.push(`value out of uint256 bounds: ${tx.value}`);
  }
  for (const [field, hex] of [
    ["data", tx.data],
    ["payerData", tx.payerData],
  ] as const) {
    try {
      hexToBytes(hex);
    } catch {
      errors.push(`${field} is not valid hex: ${hex}`);
    }
  }
  for (const entry of tx.accessList) {
    if (hexToBytes(entry.address).length !== 20) {
      errors.push(`accessList address MUST be 20 bytes, got ${entry.address}`);
    }
    for (const key of entry.storageKeys) {
      if (hexToBytes(key).length !== 32) {
        errors.push(`accessList storage key MUST be 32 bytes, got ${key}`);
      }
    }
  }
  if (!tx.payer || tx.payer.toLowerCase() === ZERO_ADDRESS) {
    errors.push("payer MUST be a non-zero 20-byte address");
  } else if (hexToBytes(tx.payer).length !== 20) {
    errors.push(`payer MUST be exactly 20 bytes, got ${tx.payer}`);
  }
  if (tx.to !== null && hexToBytes(tx.to).length !== 20) {
    errors.push(`to MUST be null or a 20-byte address, got ${tx.to}`);
  }

  return errors;
}

/**
 * Validates ECDSA signature parameters against EIP-2 low-s and secp256k1 bounds.
 */
export function validateEcdsaSignature(
  yParity: number,
  r: bigint,
  s: bigint,
): string | null {
  if (yParity !== 0 && yParity !== 1) {
    return `yParity must be 0 or 1, got ${yParity}`;
  }
  if (r <= 0n || r >= SECP256K1_N) {
    return "r must be in (0, secp256k1.n)";
  }
  if (s <= 0n || s >= SECP256K1_N) {
    return "s must be in (0, secp256k1.n)";
  }
  if (s > SECP256K1_HALF_N) {
    return "s violates EIP-2 low-s requirement (s > n/2)";
  }
  return null;
}

/**
 * Computes the 0x53 sender signing digest:
 * keccak256(0x53 || rlp([chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value, data, accessList, payer, payerData]))
 */
export function computeSenderDigest(tx: SponsoredTxUnsigned): Hex {
  const payload = toRlp([
    bigintToRlpHex(tx.chainId),
    bigintToRlpHex(tx.nonce),
    bigintToRlpHex(tx.maxPriorityFeePerGas),
    bigintToRlpHex(tx.maxFeePerGas),
    bigintToRlpHex(tx.gasLimit),
    tx.to ? (tx.to.toLowerCase() as Hex) : "0x",
    bigintToRlpHex(tx.value),
    tx.data,
    encodeAccessList(tx.accessList),
    tx.payer.toLowerCase() as Hex,
    tx.payerData,
  ]);
  return keccak256(concatHex([SPONSORED_TX_TYPE_HEX, payload]));
}

/**
 * Computes the 0x53 EOA payer signing digest:
 * keccak256(0x53 || 0x00 || rlp([chainId, sender, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit]))
 */
export function computePayerDigest(
  tx: Pick<
    SponsoredTxUnsigned,
    | "chainId"
    | "nonce"
    | "maxPriorityFeePerGas"
    | "maxFeePerGas"
    | "gasLimit"
  >,
  sender: Address,
): Hex {
  const payload = toRlp([
    bigintToRlpHex(tx.chainId),
    sender.toLowerCase() as Hex,
    bigintToRlpHex(tx.nonce),
    bigintToRlpHex(tx.maxPriorityFeePerGas),
    bigintToRlpHex(tx.maxFeePerGas),
    bigintToRlpHex(tx.gasLimit),
  ]);
  return keccak256(
    concatHex([SPONSORED_TX_TYPE_HEX, PAYER_AUTHORIZATION_MAGIC_HEX, payload]),
  );
}

/**
 * Encodes a signed 14-field 0x53 transaction envelope: 0x53 || rlp([...14 fields]).
 */
export function encodeSponsoredTx(tx: SponsoredTxSigned): Hex {
  const fieldErrors = validateSponsoredTxFields(tx);
  if (fieldErrors.length > 0) {
    throw new Error(`Invalid 0x53 transaction fields: ${fieldErrors.join("; ")}`);
  }
  const sigErr = validateEcdsaSignature(tx.yParity, tx.r, tx.s);
  if (sigErr) {
    throw new Error(`Invalid sender signature: ${sigErr}`);
  }

  const payload = toRlp([
    bigintToRlpHex(tx.chainId),
    bigintToRlpHex(tx.nonce),
    bigintToRlpHex(tx.maxPriorityFeePerGas),
    bigintToRlpHex(tx.maxFeePerGas),
    bigintToRlpHex(tx.gasLimit),
    tx.to ? (tx.to.toLowerCase() as Hex) : "0x",
    bigintToRlpHex(tx.value),
    tx.data,
    encodeAccessList(tx.accessList),
    tx.payer.toLowerCase() as Hex,
    tx.payerData,
    bigintToRlpHex(BigInt(tx.yParity)),
    bigintToRlpHex(tx.r),
    bigintToRlpHex(tx.s),
  ]);
  return concatHex([SPONSORED_TX_TYPE_HEX, payload]);
}

/**
 * Validates ECDSA signature parameters on a decoded/signed 0x53 transaction
 * against EIP-2 low-s and secp256k1 bounds. Returns `null` when valid or an
 * error description otherwise.
 */
export function validateSponsoredTxSignature(
  tx: Pick<SponsoredTxSigned, "yParity" | "r" | "s">,
): string | null {
  return validateEcdsaSignature(tx.yParity, tx.r, tx.s);
}

export interface DecodeSponsoredTxOptions {
  /**
   * Enforce secp256k1 bounds and EIP-2 low-s on `(yParity, r, s)` at decode time.
   * Defaults to `true` so `decodeSponsoredTx` matches `encodeSponsoredTx` and
   * never silently returns a transaction with a malformed or high-s signature.
   *
   * Pass `{ validateSignature: false }` ONLY for raw structural inspection;
   * callers opting out MUST call `validateSponsoredTxSignature` or `recoverSender`
   * before trusting the decoded transaction.
   */
  validateSignature?: boolean;
}

/**
 * Decodes a raw EIP-2718 0x53 transaction envelope, strictly checking the 14-field
 * RLP layout, spec field bounds, and (by default) ECDSA signature parameter bounds
 * including EIP-2 low-s.
 */
export function decodeSponsoredTx(
  rawHex: Hex,
  options: DecodeSponsoredTxOptions = {},
): SponsoredTxSigned {
  const { validateSignature = true } = options;
  const bytes = hexToBytes(rawHex);
  if (bytes.length < 2 || bytes[0] !== SPONSORED_TX_TYPE) {
    throw new Error(
      `Expected EIP-2718 type 0x53, got 0x${bytes[0]?.toString(16) ?? "empty"}`,
    );
  }
  const rlpBytes = `0x${rawHex.slice(4)}` as Hex;
  const decoded = fromRlp(rlpBytes, "hex");
  if (!Array.isArray(decoded) || decoded.length !== 14) {
    throw new Error(
      `0x53 payload MUST contain exactly 14 RLP fields, got ${Array.isArray(decoded) ? decoded.length : "non-list"}`,
    );
  }

  const [
    chainIdHex,
    nonceHex,
    maxPriorityHex,
    maxFeeHex,
    gasLimitHex,
    toHex,
    valueHex,
    dataHex,
    accessListRaw,
    payerHex,
    payerDataHex,
    yParityHex,
    rHex,
    sHex,
  ] = decoded;

  if (
    typeof chainIdHex !== "string" ||
    typeof nonceHex !== "string" ||
    typeof maxPriorityHex !== "string" ||
    typeof maxFeeHex !== "string" ||
    typeof gasLimitHex !== "string" ||
    typeof toHex !== "string" ||
    typeof valueHex !== "string" ||
    typeof dataHex !== "string" ||
    typeof payerHex !== "string" ||
    typeof payerDataHex !== "string" ||
    typeof yParityHex !== "string" ||
    typeof rHex !== "string" ||
    typeof sHex !== "string"
  ) {
    throw new Error("Invalid scalar field types in 0x53 RLP payload");
  }

  if (hexToBytes(payerHex as Hex).length !== 20) {
    throw new Error(`payer must be 20 bytes, got ${payerHex}`);
  }
  const to: Address | null =
    toHex === "0x"
      ? null
      : (() => {
          if (hexToBytes(toHex as Hex).length !== 20) {
            throw new Error(`to must be empty or 20 bytes, got ${toHex}`);
          }
          return getAddress(toHex as Hex);
        })();

  const yParityBig = rlpHexToBigint(yParityHex as Hex);
  if (yParityBig !== 0n && yParityBig !== 1n) {
    throw new Error(`Invalid y_parity: ${yParityBig}`);
  }

  const tx: SponsoredTxSigned = {
    chainId: rlpHexToBigint(chainIdHex as Hex),
    nonce: rlpHexToBigint(nonceHex as Hex),
    maxPriorityFeePerGas: rlpHexToBigint(maxPriorityHex as Hex),
    maxFeePerGas: rlpHexToBigint(maxFeeHex as Hex),
    gasLimit: rlpHexToBigint(gasLimitHex as Hex),
    to,
    value: rlpHexToBigint(valueHex as Hex),
    data: dataHex as Hex,
    accessList: decodeAccessList(accessListRaw as RlpTree),
    payer: getAddress(payerHex as Hex),
    payerData: payerDataHex as Hex,
    yParity: Number(yParityBig) as 0 | 1,
    r: rlpHexToBigint(rHex as Hex),
    s: rlpHexToBigint(sHex as Hex),
  };

  const errs = validateSponsoredTxFields(tx);
  if (errs.length > 0) {
    throw new Error(`Decoded 0x53 tx violates spec: ${errs.join("; ")}`);
  }
  if (validateSignature) {
    const sigErr = validateSponsoredTxSignature(tx);
    if (sigErr) {
      throw new Error(`Invalid sender signature: ${sigErr}`);
    }
  }
  return tx;
}

export function hashSponsoredTx(rawHex: Hex): Hex {
  return keccak256(rawHex);
}

/**
 * Signs an EOA payer authorization (65 bytes: r || s || y_parity) over `payer_digest`.
 */
export async function signEoaPayerAuthorization(
  tx: Pick<
    SponsoredTxUnsigned,
    | "chainId"
    | "nonce"
    | "maxPriorityFeePerGas"
    | "maxFeePerGas"
    | "gasLimit"
  >,
  sender: Address,
  payerPrivateKey: Hex,
): Promise<Hex> {
  const digest = computePayerDigest(tx, sender);
  const sig = await sign({ hash: digest, privateKey: payerPrivateKey });
  const rHex = padHex(sig.r, { size: 32 });
  const sHex = padHex(sig.s, { size: 32 });
  const yParity = sig.yParity ?? (sig.v === 28n ? 1 : 0);
  const yParityByte = numberToHex(yParity, { size: 1 });
  return concatHex([rHex, sHex, yParityByte]);
}

/**
 * Signs a 0x53 transaction as the sender and returns the signed object + raw EIP-2718 envelope.
 */
export async function signSponsoredTxAsSender(
  tx: SponsoredTxUnsigned,
  senderPrivateKey: Hex,
): Promise<{ signed: SponsoredTxSigned; raw: Hex; txHash: Hex }> {
  const digest = computeSenderDigest(tx);
  const sig = await sign({ hash: digest, privateKey: senderPrivateKey });
  const yParity = (sig.yParity ?? (sig.v === 28n ? 1 : 0)) as 0 | 1;
  const signed: SponsoredTxSigned = {
    ...tx,
    yParity,
    r: hexToBigInt(sig.r),
    s: hexToBigInt(sig.s),
  };
  const raw = encodeSponsoredTx(signed);
  return { signed, raw, txHash: hashSponsoredTx(raw) };
}

/**
 * Recovers the sender address from a signed 0x53 transaction, enforcing EIP-2 low-s.
 */
export async function recoverSender(tx: SponsoredTxSigned): Promise<Address> {
  const sigErr = validateEcdsaSignature(tx.yParity, tx.r, tx.s);
  if (sigErr) {
    throw new Error(`Invalid sender signature: ${sigErr}`);
  }
  const digest = computeSenderDigest(tx);
  return recoverAddress({
    hash: digest,
    signature: {
      r: padHex(bigintToRlpHex(tx.r) === "0x" ? "0x00" : bigintToRlpHex(tx.r), {
        size: 32,
      }),
      s: padHex(bigintToRlpHex(tx.s) === "0x" ? "0x00" : bigintToRlpHex(tx.s), {
        size: 32,
      }),
      yParity: tx.yParity,
    },
  });
}

/**
 * Recovers an EOA payer address from `payerData` (65 bytes: r || s || y_parity), enforcing EIP-2 low-s.
 */
export async function recoverEoaPayer(
  tx: Pick<
    SponsoredTxUnsigned,
    | "chainId"
    | "nonce"
    | "maxPriorityFeePerGas"
    | "maxFeePerGas"
    | "gasLimit"
    | "payerData"
  >,
  sender: Address,
): Promise<Address> {
  const bytes = hexToBytes(tx.payerData);
  if (bytes.length !== 65) {
    throw new Error(
      `EOA payer_data MUST be exactly 65 bytes (r||s||y_parity), got ${bytes.length}`,
    );
  }
  const rHex = `0x${tx.payerData.slice(2, 66)}` as Hex;
  const sHex = `0x${tx.payerData.slice(66, 130)}` as Hex;
  const yParity = bytes[64];

  const sigErr = validateEcdsaSignature(
    yParity,
    hexToBigInt(rHex),
    hexToBigInt(sHex),
  );
  if (sigErr) {
    throw new Error(`Invalid EOA payer signature: ${sigErr}`);
  }
  const digest = computePayerDigest(tx, sender);
  return recoverAddress({
    hash: digest,
    signature: {
      r: rHex,
      s: sHex,
      yParity,
    },
  });
}

/**
 * Computes EIP-2028 + 0x53 intrinsic gas including `payer_data` calldata byte costs,
 * access list costs, and contract creation cost.
 */
export function computeIntrinsicGas(tx: SponsoredTxUnsigned): bigint {
  let gas = 21_000n;
  if (tx.to === null) {
    gas += 32_000n;
    // EIP-3860: initcode word cost for contract creation (2 gas per 32-byte word)
    const initcodeBytes = BigInt(hexToBytes(tx.data).length);
    gas += ((initcodeBytes + 31n) / 32n) * 2n;
  }

  const countCalldataGas = (hex: Hex): bigint => {
    const bytes = hexToBytes(hex);
    let cost = 0n;
    for (const b of bytes) {
      cost += b === 0 ? 4n : 16n;
    }
    return cost;
  };

  gas += countCalldataGas(tx.data);
  gas += countCalldataGas(tx.payerData);

  for (const item of tx.accessList) {
    gas += 2_400n;
    gas += BigInt(item.storageKeys.length) * 1_900n;
  }

  return gas;
}
