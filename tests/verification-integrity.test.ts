/**
 * Verification integrity: what a PASS may mean, what may never be reported as
 * observed, and which files generated reports may never touch. The dry run
 * below talks to an in-process RPC that serves the recorded evidence.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CHALLENGE_SPONSOR_ABI } from "../src/protocol/abis.js";
import { PHAROS_ATLANTIC } from "../src/protocol/constants.js";
import { createPharosClient } from "../src/rpc/client.js";
import { checkAssertion, countByStatus, evaluateVerificationStatus } from "../src/verify/assertions.js";
import { createFixtureClient, createRecordingClient } from "../src/verify/evidence.js";
import { loadChainEvidenceFixture } from "../src/verify/historical.js";
import { PROTECTED_HISTORICAL_PATHS, assertOutputsAreNotProtected } from "../src/verify/outputs.js";
import {
  renderSubmissionProofMarkdown,
  renderVerificationMarkdown,
  runBoundaryVerification,
  type VerificationReport,
} from "../src/verify/runner.js";
import { startFakeRpc, type FakeRpc } from "./helpers/fakeRpc.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
vi.setConfig({ testTimeout: 60_000 });

const ACCOUNT_A = "0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf";
const CHALLENGE_SPONSOR = "0xfa219F1493D5ee63cEbC266327E40F0A299D431B";
const A1 = "0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919";
const B1 = "0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755";

let rpc: FakeRpc;
let declining: FakeRpc;
let dropping: FakeRpc;
let tmp: string;

beforeAll(async () => {
  // The fake indexes the fixture's raw JSON itself.
  const fixture = JSON.parse(await readFile(join(ROOT, "evidence/chain-evidence.json"), "utf8"));
  rpc = await startFakeRpc(fixture);
  declining = await startFakeRpc(fixture, { declineAll: true });
  dropping = await startFakeRpc(fixture, { dropSend: true });
  tmp = await mkdtemp(join(tmpdir(), "pharos-integrity-"));
});

afterAll(async () => {
  await Promise.all([rpc.close(), declining.close(), dropping.close()]);
  await rm(tmp, { recursive: true, force: true });
});

const paths = (name: string) => ({
  reportMarkdownPath: join(tmp, `${name}.md`),
  reportJsonPath: join(tmp, `${name}.json`),
  submissionProofPath: join(tmp, `${name}-proof.md`),
});

describe("Assertion status model", () => {
  it("a check without both sides is INCONCLUSIVE; equal is PASS; different is FAIL", () => {
    expect(checkAssertion({ id: "x", label: "x", expected: "1", observed: "1" })).toMatchObject({ status: "PASS" });
    expect(checkAssertion({ id: "x", label: "x", expected: "1", observed: "2" })).toMatchObject({ status: "FAIL" });
    expect(checkAssertion({ id: "x", label: "x", expected: "1" })).toMatchObject({ status: "INCONCLUSIVE" });
    expect(checkAssertion({ id: "x", label: "x", observed: "0" })).toMatchObject({ status: "INCONCLUSIVE" });
    // An unobserved value never equals an expected zero.
    expect(checkAssertion({ id: "x", label: "x", expected: "0" }).status).not.toBe("PASS");
  });

  it("derives one status from many assertions, honouring mandatory vs optional", () => {
    const a = (id: string, status: "PASS" | "FAIL" | "INCONCLUSIVE" | "NOT_EXECUTED", mandatory = true) => ({
      id,
      label: id,
      status,
      mandatory,
    });
    expect(evaluateVerificationStatus([a("1", "PASS"), a("2", "PASS")])).toBe("PASS");
    expect(evaluateVerificationStatus([])).toBe("NOT_EXECUTED");
    expect(evaluateVerificationStatus([a("1", "NOT_EXECUTED"), a("2", "NOT_EXECUTED", false)])).toBe("NOT_EXECUTED");
    // An optional on-chain step that was not run does not stop a prediction from passing.
    expect(evaluateVerificationStatus([a("1", "PASS"), a("2", "NOT_EXECUTED", false)])).toBe("PASS");
    expect(evaluateVerificationStatus([a("1", "PASS"), a("2", "FAIL", false)])).toBe("PASS");
    expect(evaluateVerificationStatus([a("1", "PASS"), a("2", "INCONCLUSIVE")])).toBe("INCONCLUSIVE");
    expect(evaluateVerificationStatus([a("1", "INCONCLUSIVE"), a("2", "FAIL")])).toBe("FAIL");
    expect(countByStatus(["PASS", "PASS", "FAIL", "INCONCLUSIVE", "NOT_EXECUTED"])).toEqual({
      PASS: 2,
      FAIL: 1,
      INCONCLUSIVE: 1,
      NOT_EXECUTED: 1,
    });
  });
});

describe("Protected historical evidence", () => {
  it("refuses the three v1.1.0 files by any spelling of their path, and nothing else", () => {
    for (const rel of PROTECTED_HISTORICAL_PATHS) {
      expect(() => assertOutputsAreNotProtected([join(ROOT, rel)], ROOT), rel).toThrow(/immutable historical evidence/);
      expect(() => assertOutputsAreNotProtected([join(ROOT, "reports", "..", rel)], ROOT), rel).toThrow(/immutable historical evidence/);
      if (process.platform === "win32") {
        expect(() => assertOutputsAreNotProtected([join(ROOT, rel.toUpperCase())], ROOT), rel).toThrow(/immutable historical evidence/);
      }
    }
    expect(() =>
      assertOutputsAreNotProtected(
        [join(ROOT, "reports/historical-replay.json"), join(ROOT, "reports/live-report.md"), join(ROOT, "reports/live-proof.md")],
        ROOT,
      ),
    ).not.toThrow();
  });

  it("the verification runner refuses a protected destination before it touches the client", async () => {
    let touched = 0;
    const client = new Proxy(
      {},
      {
        get: () => () => {
          touched += 1;
          throw new Error("the client must not be used");
        },
      },
    );
    for (const option of ["submissionProofPath", "reportJsonPath", "reportMarkdownPath"] as const) {
      await expect(
        runBoundaryVerification({
          client: client as never,
          rpcUrl: "http://127.0.0.1:1",
          dryRun: true,
          [option]: join(ROOT, "reports", "verification-report.json"),
        }),
        option,
      ).rejects.toThrow(/immutable historical evidence/);
    }
    expect(touched).toBe(0);
  });
});

describe("Dry run (prediction only)", () => {
  it("passes five preflight predictions and broadcasts nothing", async () => {
    const sends = rpc.calls.filter((m) => m === "eth_sendRawTransaction").length;
    const out = paths("dry-run");
    const report = await runBoundaryVerification({
      client: createPharosClient(rpc.url),
      rpcUrl: rpc.url,
      dryRun: true,
      ...out,
    });
    expect(rpc.calls.filter((m) => m === "eth_sendRawTransaction").length).toBe(sends);

    expect(report.mode).toBe("DRY_RUN");
    expect(report.summary.statusCounts).toEqual({ PASS: 5, FAIL: 0, INCONCLUSIVE: 0, NOT_EXECUTED: 0 });
    expect(report.cases.map((c) => `${c.id}=${c.status}`)).toEqual([
      "A1_IDENTITY_SPOOF=PASS",
      "A2_CALL_ISOLATION=PASS",
      "B1_SPONSORED_SUCCESS=PASS",
      "B2_APP_REVERT_ATTRIBUTION=PASS",
      "B4_ACCOUNT_B_CONTROL=PASS",
    ]);
    for (const c of report.cases) {
      expect(c.assertions?.length, c.id).toBeGreaterThan(0);
      // Nothing on-chain was observed: the on-chain step is optional and explicitly not executed.
      expect(c.assertions?.find((a) => a.id === "onchain_outcome"), c.id).toMatchObject({
        status: "NOT_EXECUTED",
        mandatory: false,
      });
      expect(c.txHash, c.id).toBeUndefined();
      expect(c.attribution, c.id).toBeUndefined();
      // Every prediction rests on an ALLOW or BLOCK the sponsor's contract actually returned.
      expect(["ALLOW", "BLOCK"]).toContain(c.preflightVerdict);
    }
    // Account snapshots are pinned to a block.
    expect([...report.initialAccounts, ...report.finalAccounts].every((a) => a.blockHash)).toBe(true);
  });

  it("cannot pass when the sponsor would decline the cases that must succeed", async () => {
    const report = await runBoundaryVerification({
      client: createPharosClient(declining.url),
      rpcUrl: declining.url,
      dryRun: true,
      ...paths("declining"),
    });
    const byId = Object.fromEntries(report.cases.map((c) => [c.id, c]));
    // The success cases need an approval; A1/A2 need a decline, which they still get.
    for (const id of ["B1_SPONSORED_SUCCESS", "B2_APP_REVERT_ATTRIBUTION", "B4_ACCOUNT_B_CONTROL"]) {
      expect(byId[id].status, id).toBe("FAIL");
    }
    expect(byId.A1_IDENTITY_SPOOF.status).toBe("PASS");
    expect(byId.A2_CALL_ISOLATION.status).toBe("PASS");
    expect(byId.B1_SPONSORED_SUCCESS.assertions?.find((a) => a.id === "preflight_allow")).toMatchObject({
      status: "FAIL",
      mandatory: true,
    });
    expect(report.summary.statusCounts).toEqual({ PASS: 2, FAIL: 3, INCONCLUSIVE: 0, NOT_EXECUTED: 0 });
  });

  it("a broadcast that fails without any node answer leaves every on-chain case INCONCLUSIVE", async () => {
    const out = paths("dropped");
    const report = await runBoundaryVerification({
      client: createPharosClient(dropping.url),
      rpcUrl: dropping.url,
      dryRun: false,
      // Throwaway keys: the RPC drops every transaction, so nothing can be broadcast.
      accountAPrivateKey: ("0x" + "11".repeat(32)) as never,
      accountBPrivateKey: ("0x" + "22".repeat(32)) as never,
      accountCPrivateKey: ("0x" + "33".repeat(32)) as never,
      ...out,
    });
    expect(dropping.calls.filter((m) => m === "eth_sendRawTransaction").length).toBeGreaterThan(0);
    expect(report.mode).toBe("LIVE");
    expect(report.cases.length).toBeGreaterThanOrEqual(5);
    for (const c of report.cases) {
      expect(c.status, c.id).toBe("INCONCLUSIVE");
      expect(c.txHash && c.explorerUrl ? "linked" : "no link", c.id).toBe("no link");
    }
    expect(report.summary.statusCounts).toEqual({ PASS: 0, FAIL: 0, INCONCLUSIVE: report.cases.length, NOT_EXECUTED: 0 });
    const proof = await readFile(out.submissionProofPath, "utf8");
    expect(proof).toContain("INCONCLUSIVE");
    expect(proof).not.toContain("pharosscan.xyz/tx/");
  });

  it("its reports say what was predicted, never what happened on-chain", async () => {
    const out = paths("dry-run");
    const report = await runBoundaryVerification({
      client: createPharosClient(rpc.url),
      rpcUrl: rpc.url,
      dryRun: true,
      ...out,
    });
    const proof = await readFile(out.submissionProofPath, "utf8");
    const md = await readFile(out.reportMarkdownPath, "utf8");
    const json = JSON.parse(await readFile(out.reportJsonPath, "utf8"));

    for (const text of [proof, md]) {
      expect(text).toMatch(/no transactions (were )?broadcast/i);
      expect(text).not.toContain("BLOCKED");
      expect(text).not.toContain("pharosscan.xyz/tx/");
      expect(text).toContain("UNKNOWN");
      for (const c of report.cases) expect(text).toContain(c.id);
    }
    expect(proof).toContain("Predicted Outcomes");
    expect(proof).toContain("NOT OBSERVED");
    // Unobserved values are printed as unknown, not as zeroes.
    expect(proof).not.toMatch(/\| `0` \|/);

    // Reproduction instructions lead with the keyless paths and mark the live one as optional.
    expect(proof).toContain("npm run verify-historical -- --offline");
    expect(proof.indexOf("--offline")).toBeLessThan(proof.indexOf("npm run verify -- --confirm-live"));
    expect(proof).toContain("not needed for evaluation");

    // JSON and Markdown tell the same story.
    expect(json.mode).toBe("DRY_RUN");
    expect(json.summary.statusCounts).toEqual(report.summary.statusCounts);
    expect(md).toContain("PASS 5 · FAIL 0 · INCONCLUSIVE 0 · NOT_EXECUTED 0");
    expect(md).toContain("DRY_RUN");
  });

  it("an inconclusive case is reported as such in every document", () => {
    const report: VerificationReport = {
      mode: "LIVE",
      generatedAt: "2026-12-12T00:00:00.000Z",
      network: "Pharos Atlantic Testnet",
      chainId: "688689",
      sponsorRegistry: "0x0000000000000000000000000000000000000001",
      challengeSponsor: "0x0000000000000000000000000000000000000002",
      targetedSponsor: "0x0000000000000000000000000000000000000003",
      targetApp: "0x0000000000000000000000000000000000000004",
      initialBlock: "1",
      finalBlock: "2",
      initialAccounts: [],
      initialPools: [],
      finalAccounts: [],
      finalPools: [],
      cases: [
        {
          id: "B1_SPONSORED_SUCCESS",
          title: "Case B1",
          passed: false,
          status: "INCONCLUSIVE",
          preflightVerdict: "ALLOW",
          broadcastError: "RPC timeout after broadcast",
          notes: [],
          assertions: [
            { id: "preflight_allow", label: "Preflight predicts ALLOW", mandatory: true, status: "PASS" },
            {
              id: "onchain_outcome",
              label: "On-chain outcome",
              mandatory: true,
              status: "INCONCLUSIVE",
              note: "RPC timeout after broadcast; the transaction may still be pending",
            },
          ],
        },
      ],
      summary: {
        totalCases: 1,
        passedCases: 0,
        statusCounts: { PASS: 0, FAIL: 0, INCONCLUSIVE: 1, NOT_EXECUTED: 0 },
        accountBControlPassed: false,
        bonusConcurrencyExecuted: false,
      },
    };
    const md = renderVerificationMarkdown(report);
    const proof = renderSubmissionProofMarkdown(report);
    for (const text of [md, proof]) {
      expect(text).toContain("INCONCLUSIVE");
      expect(text).toContain("may still be pending");
      expect(text).not.toContain("Account B executed a clean sponsored");
    }
    // The outcome table carries the status in the case's own row, not just in the summary line.
    expect(proof).toMatch(/\| \*\*B1_SPONSORED_SUCCESS\*\* \|[^\n]*\| INCONCLUSIVE — not observed \|/);

    // The same case confirmed on chain: the proof states the pass and what it rests on.
    const txHash = ("0x" + "ab".repeat(32)) as `0x${string}`;
    const confirmed: VerificationReport = {
      ...report,
      summary: { ...report.summary, passedCases: 1, statusCounts: { PASS: 1, FAIL: 0, INCONCLUSIVE: 0, NOT_EXECUTED: 0 } },
      cases: [
        {
          ...report.cases[0],
          passed: true,
          status: "PASS",
          broadcastError: undefined,
          txHash,
          explorerUrl: `https://atlantic.pharosscan.xyz/tx/${txHash}`,
          assertions: [{ id: "onchain_outcome", label: "On-chain outcome", mandatory: true, status: "PASS" }],
          attribution: {
            classification: "SPONSORED_SUCCESS",
            status: "success",
            txType: "0x53",
            feeBearer: "SPONSOR_VAULT",
            senderOrdinaryDeltaWei: 0n,
            evidenceConfidence: "CONFIRMED",
            totalFeeWei: 34266000000000n,
            sender: "0x1111111111111111111111111111111111111111",
          } as never,
        },
      ],
    };
    const passProof = renderSubmissionProofMarkdown(confirmed);
    expect(passProof).toContain("PASS 1 · FAIL 0 · INCONCLUSIVE 0");
    expect(passProof).toMatch(/\| \*\*B1_SPONSORED_SUCCESS\*\* \| `ALLOW` \| `0x53` \| SUCCESS \|/);
    expect(passProof).toContain("SPONSOR_VAULT");
    expect(passProof).toContain(`pharosscan.xyz/tx/${txHash}`);
    // No case is singled out as not passed.
    expect(passProof).not.toMatch(/^- \*\*B1_SPONSORED_SUCCESS\*\* — (FAIL|INCONCLUSIVE)/m);

    // A case that failed and one that could not be attributed are described as exactly that.
    const mixed: VerificationReport = {
      ...report,
      cases: [
        {
          ...report.cases[0],
          // Inside Boundary 2, whose narrative describes each of its cases.
          id: "B2_APP_REVERT_ATTRIBUTION",
          title: "Case B2",
          status: "FAIL",
          preflightVerdict: "ALLOW",
          broadcastError: undefined,
          assertions: [
            { id: "onchain_outcome", label: "On-chain outcome", mandatory: true, status: "FAIL", note: "Reverted unexpectedly" },
          ],
          attribution: {
            classification: "SPONSORED_UNRESOLVED",
            status: "reverted",
            txType: "0x53",
            feeBearer: "UNRESOLVED",
            senderOrdinaryDeltaWei: null,
            evidenceConfidence: "UNRESOLVED",
            totalFeeWei: 1n,
            sender: "0x1111111111111111111111111111111111111111",
          } as never,
        },
        {
          id: "B4_ACCOUNT_B_CONTROL",
          title: "Case B4",
          passed: false,
          status: "NOT_EXECUTED",
          preflightVerdict: "BLOCK",
          notes: [],
        },
      ],
      summary: { ...report.summary, statusCounts: { PASS: 0, FAIL: 1, INCONCLUSIVE: 0, NOT_EXECUTED: 1 } },
    };
    const mixedProof = renderSubmissionProofMarkdown(mixed);
    expect(mixedProof).toMatch(/\| \*\*B2_APP_REVERT_ATTRIBUTION\*\* \| `ALLOW` \| `0x53` \| FAIL — reverted \|/);
    expect(mixedProof).toContain("SPONSORED_UNRESOLVED");
    expect(mixedProof).toContain("sender balance delta UNKNOWN");
    expect(mixedProof).toContain("- **B2_APP_REVERT_ATTRIBUTION** — FAIL: On-chain outcome — Reverted unexpectedly");
    expect(mixedProof).toContain("- **B4_ACCOUNT_B_CONTROL** — NOT_EXECUTED:");
    expect(mixedProof).not.toContain("paid by the sponsor vault");
    expect(mixedProof).toContain("PASS 0 · FAIL 1 · INCONCLUSIVE 0 · NOT_EXECUTED 1");
  });
});

describe("Recording client (how the evidence fixture is captured)", () => {
  it("records each call with its encoded result or error, drops ABI fragments, and replays to the same values", async () => {
    const base = createFixtureClient((await loadChainEvidenceFixture(join(ROOT, "evidence/chain-evidence.json"))).calls);
    const { client, calls } = createRecordingClient(base);
    const balance = await client.getBalance({ address: ACCOUNT_A, blockNumber: 34314826n });
    const quota = await client.readContract({
      address: CHALLENGE_SPONSOR,
      abi: CHALLENGE_SPONSOR_ABI as never,
      functionName: "remainingBudgetWei",
      args: [ACCOUNT_A],
      blockNumber: 34314826n,
    });
    await client.request({ method: "eth_getTransactionByHash", params: [B1] });
    await expect(client.request({ method: "debug_traceTransaction", params: [A1, { tracer: "callTracer" }] })).rejects.toThrow();

    expect(calls.map((c) => c.action)).toEqual(["getBalance", "readContract", "request", "request"]);
    expect(calls[0].result).toEqual({ $bigint: "19863564000000000" });
    expect(calls[1].params).not.toHaveProperty("abi");
    expect(calls[1].result).toEqual({ $bigint: "18680000000000000" });
    expect(quota).toBe(18680000000000000n);
    expect(calls[3]).toMatchObject({ error: expect.stringContaining("debug_traceTransaction"), rpcCode: -32012, httpStatus: 403 });

    // A fresh recording replays through a new fixture client to the same values.
    const replay = createFixtureClient(calls);
    expect(await replay.getBalance({ address: ACCOUNT_A, blockNumber: 34314826n })).toBe(balance);
    await expect(replay.request({ method: "debug_traceTransaction", params: [A1, { tracer: "callTracer" }] })).rejects.toMatchObject({
      code: -32012,
      status: 403,
    });
  });
});

// Kept for completeness of the offline suite: the fixture must load through the
// same decoder the historical verifier uses.
it("loads the recorded chain-evidence fixture", async () => {
  const fixture = await loadChainEvidenceFixture(join(ROOT, "evidence/chain-evidence.json"));
  expect(fixture.schema).toBe("pharos-sponsor-guard/chain-evidence/v1");
  expect(fixture.calls.length).toBeGreaterThan(80);
  expect(fixture.chainId).toBe(688689);
});

describe("RPC client", () => {
  it("without a URL it points at the public Atlantic endpoint on the right chain, contacting nothing on construction", () => {
    vi.stubEnv("PHAROS_RPC_URL", "");
    try {
      const client = createPharosClient();
      expect(client.chain?.id).toBe(Number(PHAROS_ATLANTIC.chainId));
      const transport = client.transport as unknown as { url?: string; value?: { url?: string } };
      expect(transport.url ?? transport.value?.url).toBe(PHAROS_ATLANTIC.publicRpcUrl);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
