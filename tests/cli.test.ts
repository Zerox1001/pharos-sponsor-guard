/**
 * CLI end-to-end tests. The commands run as real child processes against an
 * in-process JSON-RPC server that serves the recorded chain evidence, so no
 * test touches the network, needs a key, or can broadcast anything.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PHAROS_ATLANTIC as _NETWORK, REFERENCE_APP_CALLDATA } from "../src/protocol/constants.js";
import type { ChainEvidenceFixture } from "../src/verify/evidence.js";
import { startFakeRpc, type FakeRpc } from "./helpers/fakeRpc.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
// Each test spawns real CLI processes (≈1 s of TypeScript start-up each).
vi.setConfig({ testTimeout: 60_000 });
const B2 = "0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc";
const ACCOUNT_A = "0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf";
const ACCOUNT_C = "0xEfE928df91bd730b25C065bcf1cC533E25CE11b2";
const REFERENCE_APP = "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983";

/**
 * Runs a project script exactly as a user would, with no key material in the
 * environment. Asynchronous on purpose: the fake RPC answers from this
 * process's event loop, which a blocking spawn would freeze.
 */
function run(script: string, args: string[] = []) {
  const env = { ...process.env } as Record<string, string | undefined>;
  for (const key of Object.keys(env)) {
    if (/PRIVATE_KEY|PHAROS_RPC_URL|PROOF_COMMIT|_PK\b|CONFIRM_SPEND/.test(key)) delete env[key];
  }
  return new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], { cwd: ROOT, env });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err += chunk));
    const timer = setTimeout(() => child.kill(), 120_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}
const cli = (args: string[]) => run("src/cli.ts", args);

let rpc: FakeRpc;
let tmp: string;
let proofBefore: string;

beforeAll(async () => {
  const fixture = JSON.parse(
    await readFile(join(ROOT, "evidence/chain-evidence.json"), "utf8"),
  ) as ChainEvidenceFixture;
  rpc = await startFakeRpc(fixture);
  tmp = await mkdtemp(join(tmpdir(), "pharos-cli-"));
  proofBefore = await readFile(join(ROOT, "SUBMISSION_PROOF.md"), "utf8");
});

afterAll(async () => {
  await rpc.close();
  await rm(tmp, { recursive: true, force: true });
});

const sends = (): number => rpc.calls.filter((m) => m === "eth_sendRawTransaction").length;
const outputs = (name: string) => ({
  json: join(tmp, `${name}.json`),
  md: join(tmp, `${name}.md`),
  proof: join(tmp, `${name}-proof.md`),
});
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, "utf8"));

describe("CLI", () => {
  it("reports its version and lists the keyless commands", async () => {
    const version = await cli(["--version"]);
    expect(version.code).toBe(0);
    expect(version.out.trim()).toBe("1.1.10");

    const help = await cli(["--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("verify-historical");
    expect(help.out).toContain("verify ");
  });

  it("refuses live verification without --confirm-live (nothing is sent)", async () => {
    const before = sends();
    const res = await cli(["verify", "--rpc", rpc.url]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("--confirm-live");
    expect(sends()).toBe(before);
  });

  it("verify-historical --offline replays the evidence fixture without a network", async () => {
    const callsBefore = rpc.calls.length;
    const o = outputs("offline");
    const res = await cli(["verify-historical", "--offline", "--out-json", o.json, "--out-md", o.md]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("OFFLINE REPLAY");
    expect(res.out).toContain("the chain was NOT queried");
    expect(res.out).toContain("Overall: PASS");
    // Offline mode must not have contacted the RPC it was never given.
    expect(rpc.calls.length).toBe(callsBefore);

    const report = await readJson(o.json);
    expect(report.mode).toBe("OFFLINE_REPLAY");
    expect(report.overall).toBe("PASS");
    expect(report.cases.map((c: { short: string; status: string }) => `${c.short}=${c.status}`)).toEqual([
      "A1=PASS", "A2=PASS", "B1=PASS", "B2=PASS", "B3=PASS", "B4=PASS",
    ]);
    const md = await readFile(o.md, "utf8");
    expect(md).toContain("The chain was **not** queried by this run");
    expect(md).toContain("| Boundary 1");
    expect(await readFile(join(ROOT, "SUBMISSION_PROOF.md"), "utf8")).toBe(proofBefore);
  });

  it("verify-historical (online, read-only) reproduces the offline replay from an RPC serving the same evidence", async () => {
    const before = sends();
    const online = outputs("online");
    const res = await cli(["verify-historical", "--rpc", rpc.url, "--out-json", online.json, "--out-md", online.md]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("READ-ONLY");
    expect(res.out).toContain("trace");
    expect(res.out).toContain("HTTP 403");
    expect(sends()).toBe(before);

    const strip = (r: Record<string, unknown>) => {
      const { generatedAt, mode, ...rest } = r;
      return JSON.stringify(rest);
    };
    const onlineReport = await readJson(online.json);
    const offlineReport = await readJson(outputs("offline").json);
    expect(onlineReport.mode).toBe("READ_ONLY");
    expect(strip(onlineReport)).toBe(strip(offlineReport));
  });

  it("attribute prints the classification and the evidence confidence behind it", async () => {
    const known = await cli(["attribute", B2, "--rpc", rpc.url]);
    expect(known.code).toBe(0);
    expect(known.out).toContain("Classification: SPONSORED_APP_REVERT");
    expect(known.out).toContain("Confidence:     CONFIRMED");
    expect(known.out).toContain("sponsor trace UNAVAILABLE");

    const unknown = await cli(["attribute", `0x${"ab".repeat(32)}`, "--rpc", rpc.url]);
    expect(unknown.code).toBe(0);
    expect(unknown.out).toContain("Classification: REJECTED_NOT_INCLUDED");
    expect(unknown.out).toContain("Confidence:     UNRESOLVED");
    expect(unknown.out).toContain("TX_NOT_FOUND");
  });

  it("budget and monitor read the sponsored state without keys", async () => {
    const budget = await cli(["budget", ACCOUNT_A, "--rpc", rpc.url]);
    expect(budget.code).toBe(0);
    expect(budget.out).toContain("budget=0.01802 PROS");

    const monitor = await cli(["monitor", "--rpc", rpc.url]);
    expect(monitor.code).toBe(0);
    expect(monitor.out).toContain("ChallengeSponsor");
    expect(monitor.out).toContain("Locked Balance:");
  });

  it("preflight defaults to the pending nonce and predicts ALLOW / BLOCK from live budgets", async () => {
    const allowed = await cli([
      "preflight", "--sender", ACCOUNT_A, "--to", REFERENCE_APP,
      "--data", REFERENCE_APP_CALLDATA.runSuccess, "--rpc", rpc.url,
    ]);
    expect(allowed.code).toBe(0);
    expect(allowed.out).toContain("Preflight Verdict: ALLOW");
    expect(allowed.out).toContain("Default nonce:");

    const blocked = await cli([
      "preflight", "--sender", ACCOUNT_C, "--to", REFERENCE_APP,
      "--data", REFERENCE_APP_CALLDATA.runSuccess, "--rpc", rpc.url,
    ]);
    expect(blocked.code).toBe(1);
    expect(blocked.out).toContain("Preflight Verdict: BLOCK");
    expect(blocked.out).toContain("Sponsor contract explicitly returned false");
    expect(blocked.out).toContain("policy checkPayment=InsufficientBudget");
  });

  it("verify --dry-run reports preflight predictions only and never broadcasts", async () => {
    const before = sends();
    const o = outputs("dry-run");
    const res = await cli([
      "verify", "--dry-run", "--rpc", rpc.url,
      "--out-json", o.json, "--out-md", o.md, "--out-proof", o.proof,
    ]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("PASS 5");
    expect(res.out).toContain("NOT_EXECUTED 0");
    expect(sends()).toBe(before);

    const report = await readJson(o.json);
    expect(report.mode).toBe("DRY_RUN");
    expect(report.summary.statusCounts).toEqual({ PASS: 5, FAIL: 0, INCONCLUSIVE: 0, NOT_EXECUTED: 0 });
    expect(report.cases.map((c: { id: string; status: string }) => `${c.id}=${c.status}`)).toEqual([
      "A1_IDENTITY_SPOOF=PASS", "A2_CALL_ISOLATION=PASS", "B1_SPONSORED_SUCCESS=PASS",
      "B2_APP_REVERT_ATTRIBUTION=PASS", "B4_ACCOUNT_B_CONTROL=PASS",
    ]);
    for (const c of report.cases) {
      expect(c.assertions.length).toBeGreaterThan(0);
      expect(c.attribution).toBeUndefined();
    }
    const proof = await readFile(o.proof, "utf8");
    expect(proof).toContain("no transactions broadcast");
    // Predictions sit in the Preflight column; nothing is presented as an observed outcome.
    expect(proof).toContain("| `BLOCK` |");
    expect(proof).toContain("| `ALLOW` |");
    expect(proof).toContain("NOT OBSERVED");
    expect(proof).not.toContain("BLOCKED");
    expect(proof).not.toContain("pharosscan.xyz/tx/");
    expect(proof).toContain("npm run verify-historical -- --offline");
    expect(proof).toContain("not needed for evaluation");
    expect(await readFile(join(ROOT, "SUBMISSION_PROOF.md"), "utf8")).toBe(proofBefore);
  });

  it("refuses to write any report over the historical evidence, in every mode", async () => {
    const res = await cli([
      "verify", "--dry-run", "--rpc", rpc.url,
      "--out-proof", join(ROOT, "SUBMISSION_PROOF.md"),
      "--out-json", join(tmp, "x.json"), "--out-md", join(tmp, "x.md"),
    ]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("Refusing to write to immutable historical evidence");
    const historical = await cli([
      "verify-historical", "--offline",
      "--out-json", join(ROOT, "reports", "verification-report.json"),
    ]);
    expect(historical.code).toBe(3);
    expect(historical.err).toContain("Refusing to write to immutable historical evidence");
    expect(await readFile(join(ROOT, "SUBMISSION_PROOF.md"), "utf8")).toBe(proofBefore);
  });

  it("exits 3 when the RPC cannot be reached: an error is neither a pass nor a finding", async () => {
    const o = outputs("unreachable");
    const res = await cli(["verify-historical", "--rpc", "http://127.0.0.1:1", "--out-json", o.json, "--out-md", o.md]);
    expect(res.code).toBe(3);
    expect(res.err.trim().length).toBeGreaterThan(0);
    expect(res.out).not.toContain("Overall: PASS");
  });

  it("the offline demo and the custom-adapter example run without keys or network", async () => {
    const demo = await run("examples/demo-offline.ts");
    expect(demo.code).toBe(0);
    expect(demo.out.trim().length).toBeGreaterThan(0);

    const adapter = await run("examples/custom-adapter.ts");
    expect(adapter.code).toBe(0);
    expect(adapter.out).toContain("SPONSORED_APP_REVERT");
  });

  it("the quota-spending example refuses to run without its explicit confirmation", async () => {
    const before = sends();
    const res = await run("examples/identity-spoof-b.ts");
    expect(res.code).not.toBe(0);
    expect(res.err).toContain("Refusing to run");
    expect(sends()).toBe(before);
  });
});
