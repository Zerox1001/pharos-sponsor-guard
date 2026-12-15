/**
 * Historical verification. The offline replay must reproduce the protected
 * v1.1.0 evidence with the current engine, refuse to bless tampered
 * expectations, say INCONCLUSIVE when an observation is missing, and never
 * write into the historical files. No test needs a network or a key.
 */
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseChecksums, sha256Normalized } from "../src/verify/evidence.js";
import {
  HISTORICAL_EXIT,
  loadHistoricalManifest,
  runHistoricalVerification,
  type HistoricalManifest,
  type HistoricalVerificationResult,
} from "../src/verify/historical.js";
import { PROTECTED_HISTORICAL_PATHS } from "../src/verify/outputs.js";
import { startFakeRpc } from "./helpers/fakeRpc.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HASH = {
  A1: "0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919",
  A2: "0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c",
  B1: "0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755",
  B2: "0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc",
  B3: "0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04",
  B4: "0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987",
} as const;
const COPIED = [
  "evidence/historical-manifest.json",
  "evidence/chain-evidence.json",
  "evidence/checksums.sha256",
  "reports/verification-report.json",
  "reports/verification-report.md",
  "SUBMISSION_PROOF.md",
  "evidence/block-activity.json",
  "package.json",
];
const PRODUCER_COMMIT = "8335bf3fcc800bee802396c7a9c4c5b7b8acef6f";

let manifest: HistoricalManifest;
let protectedReport: { producedByCommit: string; cases: Array<Record<string, any>> };
const roots: string[] = [];

/** A throwaway copy of the evidence tree, safe to tamper with. */
async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pharos-historical-"));
  roots.push(dir);
  for (const rel of COPIED) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await copyFile(join(ROOT, rel), join(dir, rel));
  }
  return dir;
}
const run = (rootDir: string, extra: Record<string, unknown> = {}) =>
  runHistoricalVerification({
    offline: true,
    rootDir,
    outJson: join(rootDir, "out.json"),
    outMd: join(rootDir, "out.md"),
    ...extra,
  } as never);
const readOut = async (rootDir: string): Promise<HistoricalVerificationResult> =>
  JSON.parse(await readFile(join(rootDir, "out.json"), "utf8"));
const caseOf = (result: HistoricalVerificationResult, short: string) => {
  const found = result.cases.find((c) => c.short === short);
  expect(found, short).toBeDefined();
  return found!;
};
const hashesOf = (rootDir: string) =>
  Promise.all(COPIED.slice(0, 6).map(async (rel) => [rel, await sha256Normalized(join(rootDir, rel))] as const));

beforeAll(async () => {
  manifest = await loadHistoricalManifest(join(ROOT, "evidence/historical-manifest.json"));
  protectedReport = JSON.parse(await readFile(join(ROOT, "reports/verification-report.json"), "utf8"));
});

afterAll(async () => {
  await Promise.all(roots.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("Historical verification", () => {
  it("the manifest transcribes the protected v1.1.0 report exactly", () => {
    expect(protectedReport.cases).toHaveLength(manifest.cases.length);
    const addressOf = (ref: unknown): string => String(typeof ref === "string" ? ref : (ref as { address: string }).address);
    const direct = [
      "status", "classification", "feeBearer", "valueWei", "gasUsed", "effectiveGasPriceWei", "totalFeeWei",
      "senderOrdinaryDeltaWei", "payerVaultDeltaWei", "quotaReservedWei", "quotaBeforeWei", "quotaAfterWei",
    ];
    for (const mc of manifest.cases) {
      const rc = protectedReport.cases.find((c) => c.id === mc.id);
      expect(rc, mc.id).toBeDefined();
      expect(rc.txHash, mc.id).toBe(mc.txHash);
      expect(String(rc.attribution.blockNumber), mc.id).toBe(String(mc.blockNumber));
      expect(String(rc.attribution.transactionIndex), mc.id).toBe(String(mc.transactionIndex));
      expect(rc.preflightVerdict, mc.id).toBe(mc.preflightVerdict);
      expect(rc.attribution.txType, mc.id).toBe(mc.txType);
      expect(rc.attribution.sender.toLowerCase(), mc.id).toBe(addressOf(manifest.accounts[mc.sender as "A"]).toLowerCase());
      // B3 is a plain type-2 transaction: it has no payer.
      const payer = rc.attribution.payer ? String(rc.attribution.payer).toLowerCase() : null;
      expect(payer, mc.id).toBe(
        mc.payer == null ? null : addressOf(manifest.contracts[mc.payer as "challengeSponsor"]).toLowerCase(),
      );
      for (const field of direct) expect(String(rc.attribution[field]), `${mc.id}.${field}`).toBe(String(mc[field]));
    }
    expect(manifest.evidenceProducer.commit).toBe(PRODUCER_COMMIT);
    // The v1.1.0 report names its producer by version; the commit comes from the repository history.
    expect(manifest.evidenceProducer.release).toBe(protectedReport.producedByCommit);
  });

  it("every file in evidence/checksums.sha256 still hashes to its recorded value", async () => {
    const entries = parseChecksums(await readFile(join(ROOT, "evidence/checksums.sha256"), "utf8"));
    expect(entries.map((e) => e.path).sort()).toEqual(
      [...PROTECTED_HISTORICAL_PATHS, "evidence/historical-manifest.json", "evidence/chain-evidence.json"].sort(),
    );
    for (const entry of entries) expect(await sha256Normalized(join(ROOT, entry.path)), entry.path).toBe(entry.sha256);
  });

  it("replays the recorded evidence offline: every case PASS, exit 0, without consulting any RPC", async () => {
    const root = await makeRoot();
    // An unreachable URL proves the chain is not queried in offline mode.
    expect(await run(root, { rpcUrl: "http://127.0.0.1:1" })).toBe(HISTORICAL_EXIT.PASS);
    const result = await readOut(root);

    expect(result.overall).toBe("PASS");
    expect(result.exitCode).toBe(0);
    expect(result.mode).toBe("OFFLINE_REPLAY");
    expect(result.cases.map((c) => `${c.short}=${c.status}`)).toEqual(["A1=PASS", "A2=PASS", "B1=PASS", "B2=PASS", "B3=PASS", "B4=PASS"]);
    for (const c of result.cases) expect(c.txHash).toBe(HASH[c.short as keyof typeof HASH]);
    expect(result.integrity.status).toBe("PASS");

    // Two boundaries plus one control that is not a boundary.
    expect(result.groups.map((g) => [g.id, g.kind, g.caseIds.join("+"), g.status])).toEqual([
      ["boundary_1", "boundary", "A1_IDENTITY_SPOOF+A2_CALL_ISOLATION", "PASS"],
      ["boundary_2", "boundary", "B2_APP_REVERT_ATTRIBUTION+B3_SELF_PAID_DIRECT_WILLPAY", "PASS"],
      ["control", "control", "B4_ACCOUNT_B_CONTROL", "PASS"],
    ]);

    expect(result.availability.receipts).toEqual({ available: 6, total: 6 });
    expect(result.availability.senderBalance).toEqual({ available: 6, total: 6 });
    expect(result.availability.accountSnapshots).toEqual({ available: 6, total: 6 });
    // Missing is reported as missing, not as zero.
    expect(result.availability.trace).toMatchObject({ UNAVAILABLE: 3, UNSUPPORTED: 0, INCOMPLETE: 0, UNINTERPRETABLE: 0 });
    expect(result.availability.traceDetail).toContain("HTTP 403");
    expect(result.availability.traceDetail).toContain("Not a sponsor decision");

    const md = await readFile(join(root, "out.md"), "utf8");
    expect(md).toContain("The chain was **not** queried by this run");
    expect(md).toContain("Account B Control (not a boundary)");
  });

  it("names its provenance: who produced the evidence and who verified it", async () => {
    const root = await makeRoot();
    await run(root);
    const result = await readOut(root);
    expect(result.evidenceProducer.commit).toBe(PRODUCER_COMMIT);
    expect(result.evidenceProducer.release).toBe("v1.1.0");
    expect(result.verifier.release).toBe("v1.1.12");
    expect(result.manifestSha256).toBe("ee0349dc99d5295d115df442e5c854b3f8e860e1bb7155f7c89d9a4ade647248");
    // Expectations come from the immutable v1.1.0 files only.
    expect(result.sources).toEqual(PROTECTED_HISTORICAL_PATHS);
  });

  it("refuses an RPC on another chain, and reports an unreachable one as an error without leaking its URL path", async () => {
    const root = await makeRoot();
    const out = { rootDir: root, outJson: join(root, "x.json"), outMd: join(root, "x.md") };
    const other = await startFakeRpc(JSON.parse(await readFile(join(root, "evidence/chain-evidence.json"), "utf8")), {
      chainId: 1,
    });
    try {
      await expect(runHistoricalVerification({ offline: false, rpcUrl: other.url, ...out })).rejects.toThrow(
        /reports chain id 1; this evidence belongs to chain 688689/,
      );
    } finally {
      await other.close();
    }
    const secret = "http://127.0.0.1:1/super-secret-token";
    const failure = await runHistoricalVerification({ offline: false, rpcUrl: secret, ...out }).then(
      () => "",
      (err: Error) => err.message,
    );
    expect(failure).toMatch(/Could not read the chain id[\s\S]*Nothing was verified/);
    expect(failure).not.toContain("super-secret-token");
  });

  it("is deterministic: two offline runs differ only by their timestamp", async () => {
    const root = await makeRoot();
    await run(root);
    const first = await readOut(root);
    await run(root);
    const second = await readOut(root);
    const { generatedAt: _a, ...a } = first;
    const { generatedAt: _b, ...b } = second;
    expect(a).toEqual(b);
    expect(first.generatedAt).not.toBe(second.generatedAt);
  });

  it("reconciles the money in exact integers", async () => {
    const root = await makeRoot();
    await run(root);
    const { finance } = await readOut(root);
    expect(finance.status).toBe("PASS");

    // Totals equal the sum of the six recorded fees.
    expect(finance.totals).toEqual({
      gasExpenditureWei: "189463000000000",
      sponsorPaidWei: "102765000000000",
      senderPaidWei: "86698000000000",
      unresolvedFeeWei: "0",
      attributionComplete: true,
      quotaConsumedWei: "990000000000000",
    });
    const sum = (ids: string[]) =>
      ids.reduce((acc, id) => acc + BigInt(finance.transactions.find((t) => t.id.includes(id))!.feeWei!), 0n);
    expect(sum(["B1", "B2", "B4"])).toBe(102765000000000n);
    expect(sum(["A1", "A2", "B3"])).toBe(86698000000000n);
    expect(finance.transactions.find((t) => t.id.includes("B2"))).toMatchObject({ feeWei: "34233000000000", payer: "SPONSOR_VAULT", quotaDeltaWei: "330000000000000" });
    expect(finance.transactions.find((t) => t.id.includes("B3"))).toMatchObject({ payer: "SENDER_ORDINARY_BALANCE" });

    // B2: gas × price = fee, and the reservation is a different, larger number.
    const b2 = finance.reservations.find((r) => r.id.includes("B2"))!;
    expect(b2).toMatchObject({ feeWei: "34233000000000", quotaReservedWei: "330000000000000", reservationProductWei: "330000000000000" });
    expect(BigInt(b2.gasLimit!) * BigInt(b2.maxFeePerGasWei!)).toBe(330000000000000n);
    expect(b2.reservedPerFee).toBe("9.6398");

    // Each account: nonce delta equals transactions sent, balance moved by exactly its fees, budget by exactly its quota.
    for (const account of finance.accounts) {
      expect(account.balanceReconciles, account.key).toBe(true);
      expect(account.budgetReconciles, account.key).toBe(true);
    }
    expect(finance.accounts.map((a) => [a.key, a.nonceDelta, a.recordedTxsSent])).toEqual([["A", "4", 4], ["B", "1", 1], ["C", "1", 1]]);

    // The vault is shared: its whole-window movement is not fully explained by our six transactions.
    expect(finance.sponsorVaultWindow).toMatchObject({
      movementWei: "205497000000000",
      recordedSponsorPaidFeesWei: "102765000000000",
      residualWei: "102732000000000",
      residualAttribution: "UNEXPLAINED",
    });
  });

  it("explains the two block ranges of the v1.1.0 report from the recorded block identities", async () => {
    const root = await makeRoot();
    await run(root);
    const { window } = await readOut(root);
    const text = JSON.stringify(window);
    // The report's "final block" was read before the three unpinned account snapshots.
    expect(text).toContain("34314911");
    expect(text).toContain("34314916");
    expect(text).toContain("34314822");
    const md = await readFile(join(root, "out.md"), "utf8");
    expect(md).toContain("34314911");
    expect(md).toContain("34314916");
  });

  it("a tampered expectation fails loudly (exit 1) instead of bending to it", async () => {
    const root = await makeRoot();
    const path = join(root, "evidence/historical-manifest.json");
    const tampered = JSON.parse(await readFile(path, "utf8"));
    const b2 = tampered.cases.find((c: { short: string }) => c.short === "B2");
    b2.classification = "SPONSORED_SUCCESS";
    await writeFile(path, JSON.stringify(tampered));

    expect(await run(root)).toBe(HISTORICAL_EXIT.FAIL);
    const result = await readOut(root);
    expect(result.overall).toBe("FAIL");
    const assertion = caseOf(result, "B2").assertions.find((a) => a.id === "classification");
    expect(assertion).toMatchObject({ status: "FAIL", expected: "SPONSORED_SUCCESS", observed: "SPONSORED_APP_REVERT" });
    // The other five cases are unaffected.
    expect(result.statusCounts).toEqual({ PASS: 5, FAIL: 1, INCONCLUSIVE: 0, NOT_EXECUTED: 0 });
  });

  it("a missing observation makes the case INCONCLUSIVE (exit 2) — it is never treated as zero", async () => {
    const root = await makeRoot();
    const path = join(root, "evidence/chain-evidence.json");
    const fixture = JSON.parse(await readFile(path, "utf8"));
    fixture.calls = fixture.calls.filter(
      (c: { action: string; params: { method?: string; params?: string[] } }) =>
        !(c.action === "request" && c.params.method === "eth_getTransactionReceipt" && c.params.params?.[0] === HASH.B2),
    );
    await writeFile(path, JSON.stringify(fixture));
    // Keep the copy self-consistent, so the missing observation — not a stale checksum — is what is under test.
    const sums = await readFile(join(root, "evidence/checksums.sha256"), "utf8");
    const hashed = await sha256Normalized(path);
    await writeFile(
      join(root, "evidence/checksums.sha256"),
      sums.replace(/^([0-9a-f]{64})(\s+)evidence\/chain-evidence\.json/m, `${hashed}$2evidence/chain-evidence.json`),
    );

    expect(await run(root)).toBe(HISTORICAL_EXIT.INCONCLUSIVE);
    const result = await readOut(root);
    expect(result.overall).toBe("INCONCLUSIVE");
    expect(result.integrity.status).toBe("PASS");
    const b2 = caseOf(result, "B2");
    expect(b2.status).toBe("INCONCLUSIVE");
    // The failed collection is itself the mandatory, inconclusive assertion.
    expect(b2.assertions.find((a) => a.id === "evidence_collection")).toMatchObject({ status: "INCONCLUSIVE", mandatory: true });
    expect(b2.assertions.some((a) => a.status === "FAIL")).toBe(false);
    expect(result.availability.receipts).toEqual({ available: 5, total: 6 });
    // A missing fee is not zero: every total it belongs to is unknown, rather than shrinking.
    expect(result.finance.transactions.find((t) => t.id === b2.id)?.feeWei).toBeNull();
    expect(result.finance.totals).toEqual({
      gasExpenditureWei: null,
      sponsorPaidWei: null,
      senderPaidWei: null,
      unresolvedFeeWei: null,
      attributionComplete: false,
      quotaConsumedWei: null,
    });
    for (const id of ["total_gas_expenditure_wei", "sponsor_paid_wei", "sender_paid_wei", "quota_consumed_wei"]) {
      expect(result.finance.assertions.find((a) => a.id === id)?.status, id).toBe("INCONCLUSIVE");
    }
    expect(result.finance.status).toBe("INCONCLUSIVE");
    expect(result.statusCounts).toEqual({ PASS: 5, FAIL: 0, INCONCLUSIVE: 1, NOT_EXECUTED: 0 });
  });

  it("a changed historical file fails integrity (exit 1) even though the chain still matches", async () => {
    const root = await makeRoot();
    const path = join(root, "SUBMISSION_PROOF.md");
    await writeFile(path, `${await readFile(path, "utf8")}\nedited after the fact\n`);
    expect(await run(root)).toBe(HISTORICAL_EXIT.FAIL);
    const result = await readOut(root);
    expect(result.integrity.status).toBe("FAIL");
    expect(result.cases.every((c) => c.status === "PASS")).toBe(true);
  });

  it("a malformed manifest or fixture is an error, never a pass", async () => {
    expect(HISTORICAL_EXIT).toEqual({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2, ERROR: 3 });
    for (const rel of ["evidence/historical-manifest.json", "evidence/chain-evidence.json"]) {
      const root = await makeRoot();
      await writeFile(join(root, rel), "{ not json");
      await expect(run(root), rel).rejects.toThrow();
    }
  });

  it("writes its reports beside the evidence, never into it", async () => {
    const root = await makeRoot();
    const before = await hashesOf(root);
    // Default destinations live under <root>/reports/historical-replay.*.
    expect(await runHistoricalVerification({ offline: true, rootDir: root })).toBe(HISTORICAL_EXIT.PASS);
    await readFile(join(root, "reports/historical-replay.json"), "utf8");
    await readFile(join(root, "reports/historical-replay.md"), "utf8");
    expect(await hashesOf(root)).toEqual(before);

    // The real project root refuses a protected destination before doing anything else.
    await expect(
      runHistoricalVerification({ offline: true, rootDir: ROOT, outMd: join(ROOT, "reports", "verification-report.md") }),
    ).rejects.toThrow(/immutable historical evidence/);
    await expect(
      runHistoricalVerification({ offline: true, rootDir: ROOT, outJson: join(ROOT, "SUBMISSION_PROOF.md") }),
    ).rejects.toThrow(/immutable historical evidence/);
    for (const entry of parseChecksums(await readFile(join(ROOT, "evidence/checksums.sha256"), "utf8"))) {
      expect(await sha256Normalized(join(ROOT, entry.path)), entry.path).toBe(entry.sha256);
    }
  });

  // ── v1.1.10 targeted regression tests (V119-01, V119-05, V119-03) ────────

  it("V119-01: tracks unresolvedFeeWei, enforces total == sponsor + sender + unresolved, and suppresses vault residual & account fee total on unresolved bearer", async () => {
    const root = await makeRoot();
    const path = join(root, "evidence/chain-evidence.json");
    const fixture = JSON.parse(await readFile(path, "utf8"));
    // Remove B2's QuotaReserved log AND B2's N-1/N balance/quota/vault reads so B2 becomes SPONSORED_UNRESOLVED
    const b2Block = 34314883;
    const b2Prev = b2Block - 1;
    fixture.calls = fixture.calls.map(
      (c: { action: string; params?: Record<string, unknown> | null; result?: Record<string, unknown>; error?: string }) => {
        if (
          c.action === "request" &&
          c.params?.method === "eth_getTransactionReceipt" &&
          Array.isArray(c.params.params) &&
          c.params.params[0] === HASH.B2 &&
          c.result
        ) {
          return { ...c, result: { ...c.result, logs: [] } };
        }
        const bn = JSON.stringify(c.params?.blockNumber ?? "");
        const isB2Block = bn.includes(String(b2Block)) || bn.includes(String(b2Prev));
        if (isB2Block && (c.action === "getBalance" || c.action === "readContract")) {
          const { result: _r, ...rest } = c;
          return { ...rest, error: "historical state pruned" };
        }
        return c;
      },
    );
    await writeFile(path, JSON.stringify(fixture));
    const sums = await readFile(join(root, "evidence/checksums.sha256"), "utf8");
    const hashed = await sha256Normalized(path);
    await writeFile(
      join(root, "evidence/checksums.sha256"),
      sums.replace(/^([0-9a-f]{64})(\s+)evidence\/chain-evidence\.json/m, `${hashed}$2evidence/chain-evidence.json`),
    );

    const exit = await run(root);
    expect(exit).toBe(HISTORICAL_EXIT.FAIL);
    const result = await readOut(root);
    const b2 = caseOf(result, "B2");
    expect(b2.attribution?.feeBearer).toBe("UNRESOLVED");

    const { totals, sponsorVaultWindow, accounts } = result.finance;
    expect(totals.attributionComplete).toBe(false);
    expect(totals.unresolvedFeeWei).toBe("34233000000000");
    // Exact accounting identity: sponsorPaid + senderPaid + unresolved === gasExpenditure
    expect(
      BigInt(totals.sponsorPaidWei!) +
        BigInt(totals.senderPaidWei!) +
        BigInt(totals.unresolvedFeeWei!),
    ).toBe(BigInt(totals.gasExpenditureWei!));
    expect(
      result.finance.assertions.find((a) => a.id === "financial_totals_balance")?.status,
    ).toBe("PASS");
    expect(
      result.finance.assertions.find((a) => a.id === "unresolved_fee_wei")?.status,
    ).toBe("FAIL");

    // Vault residual must NOT be computed when attribution is incomplete
    expect(sponsorVaultWindow.residualWei).toBeNull();
    expect(sponsorVaultWindow.residualAttribution).toBe("NOT_COMPUTED");
    expect(sponsorVaultWindow.unresolvedFeeWei).toBe("34233000000000");

    // Account A has an unresolved tx => feesPaidWei must be "unavailable", never 0 or partial
    const accA = accounts.find((a) => a.key === "A")!;
    expect(accA.feesPaidWei).toBe("unavailable");
    expect(accA.unresolvedFeeWei).toBe("34233000000000");
    expect(accA.balanceReconciles).toBeNull();
  });

  it("V119-05: separates expectedReservationWei from observedReservationWei and returns null ratio when observed reservation is missing", async () => {
    const root = await makeRoot();
    const path = join(root, "evidence/chain-evidence.json");
    const fixture = JSON.parse(await readFile(path, "utf8"));
    // Strip QuotaReserved log from B1 receipt so observedReservationWei is null while expectedReservationWei stays 330000000000000
    fixture.calls = fixture.calls.map(
      (c: { action: string; params: Record<string, unknown>; result?: Record<string, unknown> }) => {
        if (
          c.action === "request" &&
          c.params.method === "eth_getTransactionReceipt" &&
          Array.isArray(c.params.params) &&
          c.params.params[0] === HASH.B1 &&
          c.result
        ) {
          return { ...c, result: { ...c.result, logs: [] } };
        }
        return c;
      },
    );
    await writeFile(path, JSON.stringify(fixture));
    const sums = await readFile(join(root, "evidence/checksums.sha256"), "utf8");
    const hashed = await sha256Normalized(path);
    await writeFile(
      join(root, "evidence/checksums.sha256"),
      sums.replace(/^([0-9a-f]{64})(\s+)evidence\/chain-evidence\.json/m, `${hashed}$2evidence/chain-evidence.json`),
    );

    await run(root);
    const result = await readOut(root);
    const b1Res = result.finance.reservations.find((r) => r.id.includes("B1"))!;
    expect(b1Res.expectedReservationWei).toBe("330000000000000");
    expect(b1Res.observedReservationWei).toBeNull();
    expect(b1Res.reservationMatches).toBeNull();
    expect(b1Res.reservedPerFee).toBeNull();

    const md = await readFile(join(root, "out.md"), "utf8");
    expect(md).toContain("Observed reservation (wei)");
    expect(md).toContain("Expected reservation (wei)");
    expect(md).toContain("unavailable");
  });

  it("V119-03: decodes & verifies historical calldata and A1 spoofed payerData, distinguishing contradictory (FAIL) from unavailable (INCONCLUSIVE)", async () => {
    // 1) Clean replay decodes every operation and verifies A1 spoofed_payer_data
    const cleanRoot = await makeRoot();
    expect(await run(cleanRoot)).toBe(HISTORICAL_EXIT.PASS);
    const clean = await readOut(cleanRoot);
    expect(caseOf(clean, "A1").decodedOperation).toBe("ReferenceApp.run(1)");
    expect(caseOf(clean, "A2").decodedOperation).toBe("ReferenceApp.run(1)");
    expect(caseOf(clean, "B1").decodedOperation).toBe("ReferenceApp.run(1)");
    expect(caseOf(clean, "B2").decodedOperation).toBe("ReferenceApp.run(0)");
    expect(caseOf(clean, "B3").decodedOperation).toContain("ChallengeSponsor.willPay(sender=");
    expect(caseOf(clean, "B4").decodedOperation).toBe("ReferenceApp.run(1)");
    expect(caseOf(clean, "A1").assertions.find((a) => a.id === "spoofed_payer_data")?.status).toBe("PASS");

    // 2) Contradictory calldata in B2 (run(1) instead of run(0)) -> FAIL; missing payerData in A1 -> INCONCLUSIVE
    const modRoot = await makeRoot();
    const path = join(modRoot, "evidence/chain-evidence.json");
    const fixture = JSON.parse(await readFile(path, "utf8"));
    fixture.calls = fixture.calls.map(
      (c: { action: string; params: Record<string, unknown>; result?: Record<string, unknown> }) => {
        if (
          c.action === "request" &&
          c.params.method === "eth_getTransactionByHash" &&
          Array.isArray(c.params.params) &&
          c.result
        ) {
          if (c.params.params[0] === HASH.B2) {
            return {
              ...c,
              result: {
                ...c.result,
                input:
                  "0xa444f5e90000000000000000000000000000000000000000000000000000000000000001",
              },
            };
          }
          if (c.params.params[0] === HASH.A1) {
            const { payerData: _pd, payer_data: _p2, ...rest } = c.result;
            return { ...c, result: rest };
          }
        }
        return c;
      },
    );
    await writeFile(path, JSON.stringify(fixture));
    const sums = await readFile(join(modRoot, "evidence/checksums.sha256"), "utf8");
    const hashed = await sha256Normalized(path);
    await writeFile(
      join(modRoot, "evidence/checksums.sha256"),
      sums.replace(/^([0-9a-f]{64})(\s+)evidence\/chain-evidence\.json/m, `${hashed}$2evidence/chain-evidence.json`),
    );

    expect(await run(modRoot)).toBe(HISTORICAL_EXIT.FAIL);
    const mod = await readOut(modRoot);
    expect(caseOf(mod, "B2").assertions.find((a) => a.id === "call_operation")).toMatchObject({
      status: "FAIL",
      expected: "ReferenceApp.run(0)",
      observed: "ReferenceApp.run(1)",
    });
    expect(caseOf(mod, "A1").assertions.find((a) => a.id === "spoofed_payer_data")?.status).toBe(
      "INCONCLUSIVE",
    );
  });
});
