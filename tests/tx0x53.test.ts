import { describe, expect, it } from "vitest";
import { concatHex, fromRlp, toRlp } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import {
  INTERFACE_IDS,
  MAX_UINT64,
  SECP256K1_HALF_N,
  ZERO_ADDRESS,
} from "../src/protocol/constants.js";
import {
  buildPaymentContext,
  decodeWillPayReturn,
  encodeWillPayCalldata,
} from "../src/protocol/paymentContext.js";
import {
  computeIntrinsicGas,
  computePayerDigest,
  computeSenderDigest,
  decodeSponsoredTx,
  encodeSponsoredTx,
  hashSponsoredTx,
  recoverEoaPayer,
  recoverSender,
  signEoaPayerAuthorization,
  signSponsoredTxAsSender,
  validateEcdsaSignature,
  validateSponsoredTxFields,
  validateSponsoredTxSignature,
  type SponsoredTxUnsigned,
} from "../src/protocol/tx0x53.js";

/**
 * Official test vector from PharosNetwork/pharos-proposal/proposals/sponsored_transaction.md
 */
const OFFICIAL_VECTOR = {
  chainId: 1337n,
  nonce: 0n,
  maxPriorityFeePerGas: 1n,
  maxFeePerGas: 10n,
  gasLimit: 50_000n,
  to: null,
  value: 0n,
  data: "0x6000" as Hex,
  sender: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
  payer: "0x1563915e194d8cfba1943570603f7606a3115508",
  payerDigest:
    "0xa869aff4d1e5e7842591555af8f4d4ae957f4f16ce67846dae43ce4917401143" as Hex,
  payerData:
    "0x8db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f00" as Hex,
  senderDigest:
    "0xbcdd6a47eb61aebd0bf0c10495715e0b79117e7574f9c29232a13c1dd469e761" as Hex,
  signedTransaction:
    "0x53f8aa82053980010a82c3508080826000c0941563915e194d8cfba1943570603f7606a3115508b8418db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f0001a095792930f25103b264d0214d94b1474761e60ac682fcf4fb872025f7fc0464d0a04ada0eb20f64b5be56c19f9c34fcf026079129a9393da5d5171ab398a1d441eb" as Hex,
  transactionHash:
    "0xc66e09ea428485b2dbf61a7c74b39acaf302aa8670b3dd7d4f212c06709607fe" as Hex,
};

describe("Pharos 0x53 Sponsored Transaction Codec & Official Spec Vector", () => {
  it("matches the official Pharos sponsored_transaction.md vector bit-for-bit", async () => {
    const decoded = decodeSponsoredTx(OFFICIAL_VECTOR.signedTransaction);

    expect(decoded.chainId).toBe(OFFICIAL_VECTOR.chainId);
    expect(decoded.nonce).toBe(OFFICIAL_VECTOR.nonce);
    expect(decoded.maxPriorityFeePerGas).toBe(
      OFFICIAL_VECTOR.maxPriorityFeePerGas,
    );
    expect(decoded.maxFeePerGas).toBe(OFFICIAL_VECTOR.maxFeePerGas);
    expect(decoded.gasLimit).toBe(OFFICIAL_VECTOR.gasLimit);
    expect(decoded.to).toBeNull();
    expect(decoded.value).toBe(OFFICIAL_VECTOR.value);
    expect(decoded.data).toBe(OFFICIAL_VECTOR.data);
    expect(decoded.payer.toLowerCase()).toBe(OFFICIAL_VECTOR.payer);
    expect(decoded.payerData.toLowerCase()).toBe(OFFICIAL_VECTOR.payerData);

    // Re-encoding must match exact signed_transaction bytes and transaction_hash
    const reEncoded = encodeSponsoredTx(decoded);
    expect(reEncoded.toLowerCase()).toBe(OFFICIAL_VECTOR.signedTransaction);
    expect(hashSponsoredTx(reEncoded).toLowerCase()).toBe(
      OFFICIAL_VECTOR.transactionHash,
    );

    // Digests must match spec
    expect(computeSenderDigest(decoded).toLowerCase()).toBe(
      OFFICIAL_VECTOR.senderDigest,
    );
    const recoveredSender = await recoverSender(decoded);
    expect(recoveredSender.toLowerCase()).toBe(OFFICIAL_VECTOR.sender);

    expect(computePayerDigest(decoded, recoveredSender).toLowerCase()).toBe(
      OFFICIAL_VECTOR.payerDigest,
    );
    const recoveredPayer = await recoverEoaPayer(decoded, recoveredSender);
    expect(recoveredPayer.toLowerCase()).toBe(OFFICIAL_VECTOR.payer);
  });

  it("round-trips fresh EOA payer + sender signing and enforces domain separation", async () => {
    const senderKey =
      "0x1111111111111111111111111111111111111111111111111111111111111111" as Hex;
    const payerKey =
      "0x2222222222222222222222222222222222222222222222222222222222222222" as Hex;
    const senderAcct = privateKeyToAccount(senderKey);
    const payerAcct = privateKeyToAccount(payerKey);

    const baseTx: SponsoredTxUnsigned = {
      chainId: 688689n,
      nonce: 7n,
      maxPriorityFeePerGas: 1_000_000_000n,
      maxFeePerGas: 2_000_000_000n,
      gasLimit: 250_000n,
      to: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66",
      value: 0n,
      data: "0xdeadbeef",
      accessList: [],
      payer: payerAcct.address,
      payerData: "0x",
    };

    const payerSig = await signEoaPayerAuthorization(
      baseTx,
      senderAcct.address,
      payerKey,
    );
    const txWithPayer: SponsoredTxUnsigned = { ...baseTx, payerData: payerSig };
    const { raw } = await signSponsoredTxAsSender(txWithPayer, senderKey);

    const decoded = decodeSponsoredTx(raw);
    expect((await recoverSender(decoded)).toLowerCase()).toBe(
      senderAcct.address.toLowerCase(),
    );
    expect((await recoverEoaPayer(decoded, senderAcct.address)).toLowerCase()).toBe(
      payerAcct.address.toLowerCase(),
    );

    // Domain separation: sender_digest != payer_digest
    expect(computeSenderDigest(decoded)).not.toBe(
      computePayerDigest(decoded, senderAcct.address),
    );
  });

  it("rejects invalid field bounds, zero payer, non-65-byte EOA payerData, and high-s signatures", async () => {
    const badTx: SponsoredTxUnsigned = {
      chainId: MAX_UINT64 + 1n,
      nonce: 0n,
      maxPriorityFeePerGas: 20n,
      maxFeePerGas: 10n,
      gasLimit: 50_000n,
      to: null,
      value: 0n,
      data: "0x",
      accessList: [],
      payer: ZERO_ADDRESS,
      payerData: "0x1234",
    };

    const errs = validateSponsoredTxFields(badTx);
    expect(errs.length).toBeGreaterThanOrEqual(3);

    expect(validateEcdsaSignature(0, 1n, SECP256K1_HALF_N + 1n)).toContain(
      "low-s",
    );
    await expect(
      recoverEoaPayer(
        { ...badTx, chainId: 688689n, payer: "0x1563915e194d8cfba1943570603f7606a3115508" },
        "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
      ),
    ).rejects.toThrow("65 bytes");
  });

  it("computes 0x53 intrinsic gas including payerData calldata costs", () => {
    const tx: SponsoredTxUnsigned = {
      chainId: 688689n,
      nonce: 0n,
      maxPriorityFeePerGas: 1n,
      maxFeePerGas: 10n,
      gasLimit: 100_000n,
      to: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66",
      value: 0n,
      data: "0x00ff", // 4 + 16 = 20
      accessList: [],
      payer: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66",
      payerData: "0x0000aa", // 4 + 4 + 16 = 24
    };
    expect(computeIntrinsicGas(tx)).toBe(21_000n + 20n + 24n);
  });

  it("rejects value above uint256 and malformed access-list entries; adds EIP-3860 initcode cost on creation", () => {
    const base: SponsoredTxUnsigned = {
      chainId: 688689n,
      nonce: 0n,
      maxPriorityFeePerGas: 1n,
      maxFeePerGas: 10n,
      gasLimit: 100_000n,
      to: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66",
      value: 0n,
      data: "0x",
      accessList: [],
      payer: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66",
      payerData: "0x",
    };
    const errs = validateSponsoredTxFields({
      ...base,
      value: 2n ** 256n,
      accessList: [
        {
          address: "0x1234" as SponsoredTxUnsigned["payer"],
          storageKeys: ["0x00"],
        },
      ],
    });
    expect(errs.some((e) => e.includes("value out of uint256"))).toBe(true);
    expect(errs.some((e) => e.includes("accessList address"))).toBe(true);
    expect(errs.some((e) => e.includes("storage key"))).toBe(true);

    const creation = computeIntrinsicGas({ ...base, to: null, data: "0x" + "00".repeat(32) });
    // 21000 base + 32000 creation + 32 bytes * 4 calldata + 1 word * 2 initcode
    expect(creation).toBe(21_000n + 32_000n + 128n + 2n);
  });
});

describe("PaymentContext & ISponsor.willPay Return Validation", () => {
  it("encodes 8-field PaymentContext with exact selector 0x1e0cf379", () => {
    const ctx = buildPaymentContext(
      {
        chainId: 688689n,
        nonce: 1n,
        maxPriorityFeePerGas: 1_000_000_000n,
        maxFeePerGas: 2_000_000_000n,
        gasLimit: 200_000n,
        to: null,
        value: 0n,
        data: "0x6000",
        accessList: [],
        payer: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66",
        payerData: "0x",
      },
      "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
    );
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0].to).toBe(ZERO_ADDRESS);

    const calldata = encodeWillPayCalldata(ctx);
    expect(calldata.slice(0, 10)).toBe(INTERFACE_IDS.ISPONSOR);
  });

  it("strictly enforces canonical 32-byte ABI boolean return for willPay", () => {
    expect(
      decodeWillPayReturn(
        "0x0000000000000000000000000000000000000000000000000000000000000001",
      ),
    ).toEqual({ canonical: true, willing: true });

    expect(
      decodeWillPayReturn(
        "0x0000000000000000000000000000000000000000000000000000000000000000",
      ).willing,
    ).toBe(false);

    // Dirty upper bits (0x...02) MUST be rejected as non-canonical
    const dirty = decodeWillPayReturn(
      "0x0000000000000000000000000000000000000000000000000000000000000002",
    );
    expect(dirty.canonical).toBe(false);
    expect(dirty.willing).toBe(false);

    // Empty return MUST be rejected
    const empty = decodeWillPayReturn("0x");
    expect(empty.canonical).toBe(false);
    expect(empty.willing).toBe(false);
  });
});

// ── Malformed-input rejection (v1.1.8) ──────────────────────────────────────
// decodeSponsoredTx must reject malformed envelopes explicitly — never
// normalize or partially accept them. Crafting helper mutates one field of
// the official vector's RLP field list and re-encodes with viem `toRlp`.
function withField(index: number, value: unknown): Hex {
  const fields = fromRlp(
    `0x${OFFICIAL_VECTOR.signedTransaction.slice(4)}`,
    "hex",
  ) as unknown[];
  fields[index] = value;
  return concatHex(["0x53", toRlp(fields as never)]);
}
const RAW = OFFICIAL_VECTOR.signedTransaction;

describe("0x53 malformed-input rejection", () => {
  it("rejects a wrong EIP-2718 type prefix", () => {
    expect(() => decodeSponsoredTx(("0x02" + RAW.slice(4)) as Hex)).toThrow(/0x53/);
  });

  it("rejects a truncated payload", () => {
    expect(() => decodeSponsoredTx(RAW.slice(0, 100) as Hex)).toThrow();
  });

  it("rejects trailing bytes after the RLP payload", () => {
    expect(() => decodeSponsoredTx(concatHex([RAW, "0xff"]))).toThrow(/trailing/);
  });

  it("rejects 13-field payloads", () => {
    const fields = fromRlp(`0x${RAW.slice(4)}`, "hex") as unknown[];
    expect(() =>
      decodeSponsoredTx(concatHex(["0x53", toRlp(fields.slice(0, 13) as never)])),
    ).toThrow(/exactly 14/);
  });

  it("rejects 15-field payloads", () => {
    const fields = fromRlp(`0x${RAW.slice(4)}`, "hex") as unknown[];
    expect(() =>
      decodeSponsoredTx(concatHex(["0x53", toRlp([...fields, "0x01"] as never)])),
    ).toThrow(/exactly 14/);
  });

  it("rejects non-canonical integer encodings (leading zero byte)", () => {
    expect(() => decodeSponsoredTx(withField(1, "0x00ff"))).toThrow(/Non-canonical/);
  });

  it("rejects invalid hex characters", () => {
    expect(() => decodeSponsoredTx("0x53zz" as Hex)).toThrow();
  });

  it("rejects odd-length hex input", () => {
    expect(() => decodeSponsoredTx((RAW + "0") as Hex)).toThrow();
  });

  it("rejects a scalar where the access list must be", () => {
    expect(() => decodeSponsoredTx(withField(8, "0x1234"))).toThrow(/accessList/);
  });

  it("rejects one-field access-list entries", () => {
    expect(() =>
      decodeSponsoredTx(
        withField(8, [["0x1111111111111111111111111111111111111111"]]),
      ),
    ).toThrow(/accessList tuple/);
  });

  it("rejects three-field access-list entries", () => {
    expect(() =>
      decodeSponsoredTx(
        withField(8, [
          ["0x1111111111111111111111111111111111111111", ["0x" + "00".repeat(32)], "0x01"],
        ]),
      ),
    ).toThrow(/accessList tuple/);
  });

  it("rejects access-list storage keys that are not 32 bytes", () => {
    expect(() =>
      decodeSponsoredTx(
        withField(8, [
          ["0x1111111111111111111111111111111111111111", ["0x" + "00".repeat(31)]],
        ]),
      ),
    ).toThrow(/32 bytes/);
  });

  it("rejects a 19-byte payer address", () => {
    expect(() => decodeSponsoredTx(withField(9, "0x" + "22".repeat(19)))).toThrow(/payer must be 20 bytes/);
  });

  it("rejects a 19-byte `to` address", () => {
    expect(() => decodeSponsoredTx(withField(5, "0x" + "33".repeat(19)))).toThrow(/to must be empty or 20 bytes/);
  });

  it("rejects y_parity other than 0 or 1", () => {
    expect(() => decodeSponsoredTx(withField(11, "0x02"))).toThrow(/y_parity/);
  });

  it("rejects r=0, s=0, and out-of-range ECDSA signature parameters by default at decode time", () => {
    expect(() => decodeSponsoredTx(withField(12, "0x"))).toThrow(/Invalid sender signature: r must be/);
    expect(() => decodeSponsoredTx(withField(13, "0x"))).toThrow(/Invalid sender signature: s must be/);
    expect(() => decodeSponsoredTx(withField(12, ("0x" + "ff".repeat(32)) as Hex))).toThrow(
      /Invalid sender signature: r must be/,
    );
  });

  it("rejects a high-s signature by default at decode time, and allows opt-out structural decode that still fails recovery", async () => {
    const highSHex = `0x${(SECP256K1_HALF_N + 1n).toString(16).padStart(64, "0")}` as Hex;
    const rawHighS = withField(13, highSHex);

    // Default strict decode rejects high-s immediately (matches encodeSponsoredTx)
    expect(() => decodeSponsoredTx(rawHighS)).toThrow(/low-s/);
    expect(() => decodeSponsoredTx(withField(13, ("0x" + "ff".repeat(32)) as Hex))).toThrow(
      /Invalid sender signature/,
    );

    // Explicit structural opt-out still fails validateSponsoredTxSignature and recoverSender
    const structural = decodeSponsoredTx(rawHighS, { validateSignature: false });
    expect(structural.s).toBe(SECP256K1_HALF_N + 1n);
    expect(validateSponsoredTxSignature(structural)).toContain("low-s");
    await expect(recoverSender(structural)).rejects.toThrow(/low-s|Invalid sender/);

    const structuralZeroR = decodeSponsoredTx(withField(12, "0x"), {
      validateSignature: false,
    });
    expect(structuralZeroR.r).toBe(0n);
    expect(validateSponsoredTxSignature(structuralZeroR)).toContain("r must be");
    await expect(recoverSender(structuralZeroR)).rejects.toThrow(/Invalid sender/);

    // Valid signature passes both strict decode and validateSponsoredTxSignature
    const valid = decodeSponsoredTx(RAW);
    expect(validateSponsoredTxSignature(valid)).toBeNull();
  });
});
