/**
 * Fee attribution is an evidence model: each classification says what it rests
 * on, how confident that evidence is, and what could not be observed. Every
 * test replays the recorded chain evidence; none touches the network.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { getAddress, type PublicClient } from "viem";
import {
  attributeTransactionFee,
  challengeSponsorAdapter,
  collectAttributionEvidence,
  interpretAttributionEvidence,
  type AttributionEvidence,
  type EvidenceConfidence,
  type FeeAttributionResult,
  type TraceAvailability,
} from "../src/diagnostics/feeAttribution.js";
import { INTERFACE_IDS } from "../src/protocol/constants.js";
import { runCustomAdapterDemo } from "../examples/custom-adapter.js";
import { createFixtureClient, decodeJson, encodeJson } from "../src/verify/evidence.js";
import { loadChainEvidenceFixture } from "../src/verify/historical.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HASH = {
  A1: "0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919",
  A2: "0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c",
  B1: "0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755",
  B2: "0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc",
  B3: "0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04",
  B4: "0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987",
} as const;
/** Stronger evidence has a higher rank. */
const RANK: Record<EvidenceConfidence, number> = { CONFIRMED: 3, CORROBORATED: 2, INFERRED: 1, UNRESOLVED: 0 };
const OPTS = { adapter: challengeSponsorAdapter };
const reasonsOf = (r: FeeAttributionResult): string => JSON.stringify(r.reasons);
const interpret = (evidence: AttributionEvidence) => interpretAttributionEvidence(evidence, challengeSponsorAdapter);

type Args = Record<string, any>;
type Action = (args: Args) => Promise<unknown>;

let base: PublicClient;
let recorded: Record<string, FeeAttributionResult>;

/** The recorded client with one action replaced; everything else replays the recording. */
function withActions(overrides: Partial<Record<"request" | "getBlock" | "getBalance" | "readContract", Action>>): PublicClient {
  const replay = (name: "request" | "getBlock" | "getBalance" | "readContract") => (args: Args) =>
    (overrides[name] ?? ((a: Args) => base[name](a)))(args);
  return {
    request: replay("request"),
    getBlock: replay("getBlock"),
    getBalance: replay("getBalance"),
    readContract: replay("readContract"),
  } as unknown as PublicClient;
}

const traceAnswering = (respond: (args: Args) => Promise<unknown>) =>
  withActions({
    request: (a) => (a.method === "debug_traceTransaction" ? respond(a) : base.request(a)),
  });
/** The same chain, but with the payer's events stripped from every receipt. */
const receiptsWithoutLogsRequest = (): Action => async (a) =>
  a.method === "eth_getTransactionReceipt" ? { ...((await base.request(a)) as object), logs: [] } : base.request(a);
const receiptsWithoutLogs = () => withActions({ request: receiptsWithoutLogsRequest() });
const balancesUnavailable = () => withActions({ getBalance: () => Promise.reject(new Error("state pruned")) });
const unchanged = <T extends { before: bigint | null }>(pair: T | null): T | null =>
  pair ? { ...pair, after: pair.before } : pair;

beforeAll(async () => {
  base = createFixtureClient((await loadChainEvidenceFixture(join(ROOT, "evidence/chain-evidence.json"))).calls);
  recorded = {};
  for (const [key, hash] of Object.entries(HASH)) {
    recorded[key] = await attributeTransactionFee(base, hash, undefined, undefined, OPTS);
  }
});

describe("Fee-attribution evidence confidence", () => {
  it("classifies the six historical transactions as the v1.1.0 report recorded them", () => {
    const expected = {
      A1: ["SPONSOR_DECLINED_SENDER_PAID", "CORROBORATED"],
      A2: ["SPONSOR_DECLINED_SENDER_PAID", "CORROBORATED"],
      B1: ["SPONSORED_SUCCESS", "CONFIRMED"],
      B2: ["SPONSORED_APP_REVERT", "CONFIRMED"],
      B3: ["SELF_PAID_DIRECT", "CONFIRMED"],
      B4: ["SPONSORED_SUCCESS", "CONFIRMED"],
    } as const;
    for (const [key, [classification, confidence]] of Object.entries(expected)) {
      expect([recorded[key].classification, recorded[key].evidenceConfidence], key).toEqual([classification, confidence]);
    }
    expect(reasonsOf(recorded.B2)).toContain("PAYER_APPROVAL_LOG");
    expect(reasonsOf(recorded.B2)).toContain("QUOTA_DECREASED");
    // The vault reads are found even though the default registry address is spelled in lower case.
    expect(reasonsOf(recorded.A1)).toContain("VAULT_UNCHANGED");
    expect(reasonsOf(recorded.A1)).not.toContain("VAULT_BALANCE_UNAVAILABLE");
  });

  it("replays a recorded call whatever the case of its addresses", async () => {
    const recorded = (await loadChainEvidenceFixture(join(ROOT, "evidence/chain-evidence.json"))).calls.find(
      (c) => c.action === "readContract" && c.params.functionName === "lockedBalanceOf",
    )!;
    for (const address of [String(recorded.params.address).toLowerCase(), getAddress(String(recorded.params.address))]) {
      await expect(base.readContract({ ...recorded.params, address } as never)).resolves.toBe(409997739335000000000n);
    }
    // A different address is still a different call.
    await expect(
      base.readContract({ ...recorded.params, address: "0x1111111111111111111111111111111111111111" } as never),
    ).rejects.toThrow(/no recorded response/);
  });

  it("collect → interpret is the same engine as the one-shot call", async () => {
    for (const [key, hash] of Object.entries(HASH)) {
      const split = interpret(await collectAttributionEvidence(base, hash, OPTS));
      expect(split.classification, key).toBe(recorded[key].classification);
      expect(split.evidenceConfidence, key).toBe(recorded[key].evidenceConfidence);
      expect(split.feeBearer, key).toBe(recorded[key].feeBearer);
    }
  });

  it("every evidence item names its source, scope and availability", () => {
    for (const result of Object.values(recorded)) {
      expect(result.evidence.length).toBeGreaterThan(0);
      for (const item of result.evidence) {
        expect(item.source.length, item.source).toBeGreaterThan(0);
        expect(["transaction", "block", "snapshot"]).toContain(item.scope);
        expect(["AVAILABLE", "UNAVAILABLE", "NOT_APPLICABLE"]).toContain(item.availability);
        // Block-pinned observations carry the hash of the block they were read at.
        if (item.scope === "block") expect(item.blockHash).toMatch(/^0x[0-9a-f]{64}$/);
      }
    }
  });

  it("a refused trace is UNAVAILABLE — it is never read as a sponsor decision", () => {
    for (const key of ["A1", "A2", "B2"] as const) {
      expect(recorded[key].traceAvailability, key).toBe("UNAVAILABLE");
      expect(reasonsOf(recorded[key])).toContain("TRACE_UNAVAILABLE");
    }
    // B2 stays CONFIRMED: the payer's approval log decides it, with the trace unavailable.
    expect(recorded.B2.evidenceConfidence).toBe("CONFIRMED");
    expect(reasonsOf(recorded.B2)).not.toContain("SPONSOR_DECLINED_LOG");
  });

  it("maps what the trace endpoint did onto an availability value", async () => {
    const collected = await collectAttributionEvidence(base, HASH.B2, OPTS);
    const payer = (collected.tx!.payer as string).toLowerCase();
    const input = `${INTERFACE_IDS.ISPONSOR}${"00".repeat(32)}`;
    const frame = (output: string) => ({ sponsorWillPay: { to: payer, input, output } });
    const TRUE = `0x${"0".repeat(63)}1`;
    const FALSE = `0x${"0".repeat(64)}`;
    const refuses = (err: Error) => () => Promise.reject(err);
    const cases: Array<[string, (a: Args) => Promise<unknown>, TraceAvailability, boolean | null, string]> = [
      ["canonical true", frame(TRUE), "AVAILABLE", true, ""],
      ["canonical false", frame(FALSE), "AVAILABLE", false, ""],
      ["reverting frame", { sponsorWillPay: { to: payer, input, error: "execution reverted" } }, "AVAILABLE", false, ""],
      ["non-canonical output", frame("0x1234"), "UNINTERPRETABLE", null, "TRACE_UNINTERPRETABLE"],
      ["no sponsorWillPay frame", { type: "CALL", calls: [] }, "INCOMPLETE", null, "TRACE_INCOMPLETE"],
      ["method not implemented (-32601)", refuses(Object.assign(new Error("Method not found"), { code: -32601 })), "UNSUPPORTED", null, "TRACE_UNSUPPORTED"],
      ["refused by the endpoint (HTTP 403)", refuses(Object.assign(new Error('Method "debug_traceTransaction" is not available on this public endpoint.'), { code: -32012, status: 403 })), "UNAVAILABLE", null, "TRACE_UNAVAILABLE"],
      ["transport failure", refuses(new Error("socket hang up")), "UNAVAILABLE", null, "TRACE_UNAVAILABLE"],
    ];
    for (const [label, response, availability, approved, reason] of cases) {
      const deliver = typeof response === "function" ? response : () => Promise.resolve(response);
      const evidence = await collectAttributionEvidence(traceAnswering(deliver), HASH.B2, OPTS);
      expect([evidence.trace.availability, evidence.trace.sponsorApproved], label).toEqual([availability, approved]);
      if (reason) expect(reasonsOf(interpret(evidence)), label).toContain(reason);
    }
  });

  it("an unreadable balance is 'unavailable' — never zero", async () => {
    const evidence = await collectAttributionEvidence(balancesUnavailable(), HASH.B1, OPTS);
    expect(evidence.senderBalance?.before).toBeNull();
    expect(evidence.senderBalance?.error).toBeTruthy();
    const result = interpret(evidence);
    expect(reasonsOf(result)).toContain("SENDER_BALANCE_UNAVAILABLE");
    expect(reasonsOf(result)).not.toContain("SENDER_PAID_ZERO");
  });

  it("without the approval log: a success receipt still proves approval; a reverted one is downgraded and says so", async () => {
    // A declined sponsored call is not executed, so status 0x1 on a 0x53 transaction can only follow an approval.
    const success = interpret(await collectAttributionEvidence(receiptsWithoutLogs(), HASH.B1, OPTS));
    expect(success.classification).toBe("SPONSORED_SUCCESS");
    expect(success.evidenceConfidence).toBe("CONFIRMED");
    expect(reasonsOf(success)).toContain("RECEIPT_SUCCESS");

    // Status 0x0 alone cannot separate a decline from an application revert.
    const reverted = interpret(await collectAttributionEvidence(receiptsWithoutLogs(), HASH.B2, OPTS));
    expect(reverted.classification).toBe(recorded.B2.classification);
    expect(RANK[reverted.evidenceConfidence]).toBeLessThan(RANK.CONFIRMED);
    expect(RANK[reverted.evidenceConfidence]).toBeGreaterThan(RANK.UNRESOLVED);
    expect(reasonsOf(reverted)).toContain("VAULT_DEBITED");
    expect(reasonsOf(reverted)).toContain("QUOTA_DECREASED");
  });

  it("a sender who paid nothing is never reported as having paid", async () => {
    const vaultUnavailable = withActions({
      request: receiptsWithoutLogsRequest(),
      readContract: (a: Args) =>
        a.functionName === "lockedBalanceOf" ? Promise.reject(new Error("state pruned")) : base.readContract(a),
    });
    const evidence = await collectAttributionEvidence(vaultUnavailable, HASH.B2, OPTS);
    const result = interpret({ ...evidence, policyQuota: unchanged(evidence.policyQuota) });
    expect(result.classification).not.toBe("SPONSOR_DECLINED_SENDER_PAID");
    expect(result.feeBearer).not.toBe("SENDER_ORDINARY_BALANCE");
    expect(reasonsOf(result)).toContain("SENDER_PAID_ZERO");
  });

  it("contradictory observations are UNRESOLVED, not a guess", async () => {
    const evidence = await collectAttributionEvidence(receiptsWithoutLogs(), HASH.B2, OPTS);
    const unchanged = (pair: AttributionEvidence["payerVault"]) => (pair ? { ...pair, after: pair.before } : pair);
    const result = interpret({ ...evidence, payerVault: unchanged(evidence.payerVault), policyQuota: unchanged(evidence.policyQuota) });
    // Sender paid nothing, the vault did not move, the quota did not move: nobody visibly paid.
    expect(result.evidenceConfidence).toBe("UNRESOLVED");
    expect(result.conflicts.length).toBeGreaterThan(0);
    expect(reasonsOf(result)).toContain("EVIDENCE_CONTRADICTORY");
  });

  it("a transaction the node does not know is unresolved — not a sponsor decline", async () => {
    const evidence = await collectAttributionEvidence(receiptsWithoutLogs(), HASH.B1, OPTS);
    const result = interpret({
      ...evidence,
      tx: null,
      receipt: null,
      senderBalance: null,
      payerVault: null,
      policyQuota: null,
      trace: { availability: "NOT_APPLICABLE", sponsorApproved: null },
    });
    expect(result.classification).toBe("REJECTED_NOT_INCLUDED");
    expect(result.sponsorApproved).toBeNull();
    expect(result.evidenceConfidence).toBe("UNRESOLVED");
    expect(reasonsOf(result)).toContain("TX_NOT_FOUND");
  });

  it("an adapter that does not support the payer leaves the quota unobserved instead of reading a foreign contract", async () => {
    const untouched = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("the client must not be called");
        },
      },
    ) as unknown as PublicClient;
    const quota = await challengeSponsorAdapter.getQuotaSnapshot(
      untouched,
      "0x1111111111111111111111111111111111111111",
      "0x2222222222222222222222222222222222222222",
      1n,
      0n,
    );
    expect(quota).toEqual({ quotaBeforeWei: null, quotaAfterWei: null });
  });

  it("the custom-adapter example: a sponsor with another event scheme is classified by its adapter, not guessed", async () => {
    const lines = (await runCustomAdapterDemo()).join("\n");
    // Without an adapter that understands the payer, the engine says unresolved.
    expect(lines).toContain("SPONSORED_UNRESOLVED");
    // With one, the same receipt is read from the payer's own event.
    expect(lines).toContain("SPONSORED_APP_REVERT");
    expect(lines).toContain("CONFIRMED");
  });

  it("serialises wei values exactly, above and below 2^53", () => {
    const value = { fee: 34233000000000n, vault: 409997636603000000000n, tiny: 1n, label: "B2" };
    expect(decodeJson(encodeJson(value))).toEqual(value);
    expect(JSON.stringify(encodeJson(value))).toContain('{"$bigint":"409997636603000000000"}');
  });
});
