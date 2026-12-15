#!/usr/bin/env node
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { Command } from "commander";
import { formatEther, formatGwei, getAddress, type Address, type Hex } from "viem";
import { attributeTransactionFee } from "./diagnostics/feeAttribution.js";
import { runPreflightGuard } from "./guard/preflight.js";
import {
  formatPoolSnapshotText,
  snapshotSponsorPools,
} from "./monitor/poolMonitor.js";
import { CHALLENGE_SPONSOR_ABI } from "./protocol/abis.js";
import { ATLANTIC_CONTRACTS, PHAROS_ATLANTIC } from "./protocol/constants.js";
import { decodeSponsoredTx, recoverSender } from "./protocol/tx0x53.js";
import { createPharosClient, resolvePendingNonce } from "./rpc/client.js";
import { scanWorkspaceForSecrets } from "./security/secretScan.js";
import {
  HISTORICAL_EXIT,
  runHistoricalVerification,
} from "./verify/historical.js";
import { assertOutputsAreNotProtected } from "./verify/outputs.js";
import { runBoundaryVerification } from "./verify/runner.js";

const program = new Command();

program
  .name("pharos-sponsor-guard")
  .description(
    "Preflight guard, receipt fee-attribution parser, sponsor pool monitor, and boundary verifier for Pharos 0x53 sponsored transactions.",
  )
  .version("1.1.12");

function printJson(obj: unknown): void {
  console.log(
    JSON.stringify(obj, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2),
  );
}

/**
 * Verification safety gate (exported for tests): live verification broadcasts
 * transactions and spends sponsor quota, so it requires explicit confirmation.
 * Offline modes (verify-historical --offline, judge-demo, demo) and read-only
 * RPC modes (verify --dry-run, verify-historical, attribute, replay-proof) never trigger this.
 */
export function assertLiveConfirmation(opts: {
  dryRun?: boolean;
  confirmLive?: boolean;
}): void {
  if (!opts.dryRun && !opts.confirmLive) {
    throw new Error(
      "Live verification requires explicit confirmation (--confirm-live): it broadcasts transactions and spends sponsor quota. Use --dry-run for a read-only check, or re-run with --confirm-live.",
    );
  }
}

// ── 1. preflight ────────────────────────────────────────────────────────────
program
  .command("preflight")
  .description(
    "Run 6-stage preflight guard on a candidate 0x53 sponsored transaction before broadcast (read-only RPC)",
  )
  .requiredOption("--sender <address>", "Sender address")
  .requiredOption("--to <address>", "Target contract address")
  .option("--data <hex>", "Calldata hex", "0x")
  .option("--value <wei>", "Value in wei", "0")
  .option(
    "--payer <address>",
    "Sponsor payer address",
    process.env.CHALLENGE_SPONSOR_ADDRESS ||
      process.env.TARGETED_SPONSOR_ADDRESS ||
      ATLANTIC_CONTRACTS.challengeSponsor,
  )
  .option("--payer-data <hex>", "Contract payerData or 65-byte EOA sig", "0x")
  .option("--gas-limit <gas>", "Gas limit", "150000")
  .option("--max-fee <wei>", "maxFeePerGas in wei (defaults to 1.2x baseFee + 1 gwei)")
  .option("--max-priority-fee <wei>", "maxPriorityFeePerGas in wei", "0")
  .option("--nonce <n>", "Sender nonce (defaults to the pending-pool nonce, falling back to latest; see nonceSource in the sender_state check)")
  .option("--rpc <url>", "RPC URL")
  .option("--json", "Output JSON", false)
  .action(async (opts) => {
    const client = createPharosClient(opts.rpc);
    const sender = getAddress(opts.sender);
    // Same nonce policy as the SDK (pending first, explicit latest fallback), so
    // a CLI-built transaction satisfies the SDK's own sender_state nonce check.
    const [nonce, block] = await Promise.all([
      resolvePendingNonce(client, sender),
      client.getBlock({ blockTag: "latest" }),
    ]);
    const baseFee = block.baseFeePerGas ?? 1_000_000_000n;
    const maxPriority = BigInt(opts.maxPriorityFee);
    const maxFee = opts.maxFee
      ? BigInt(opts.maxFee)
      : (baseFee * 12n) / 10n + 1_000_000_000n;

    const report = await runPreflightGuard({
      client,
      sender,
      tx: {
        chainId: PHAROS_ATLANTIC.chainId,
        nonce: opts.nonce !== undefined ? BigInt(opts.nonce) : BigInt(nonce.nonce),
        maxPriorityFeePerGas: maxPriority,
        maxFeePerGas: maxFee,
        gasLimit: BigInt(opts.gasLimit),
        to: getAddress(opts.to),
        value: BigInt(opts.value),
        data: opts.data as Hex,
        accessList: [],
        payer: getAddress(opts.payer),
        payerData: opts.payerData as Hex,
      },
    });

    if (opts.json) {
      printJson(report);
    } else {
      console.log(
        `\n=== Preflight Verdict: ${report.verdict} (${report.payerKind} payer ${report.payer}) ===`,
      );
      console.log(
        `Sender: ${report.sender} | Intrinsic Gas: ${report.intrinsicGas} | Worst-case Liability: ${formatEther(report.worstCaseSponsorLiabilityWei)} PROS`,
      );
      if (opts.nonce === undefined) {
        console.log(
          `Default nonce: ${nonce.nonce} (source: ${nonce.source}${nonce.pendingSupported ? "" : " — pending tag unsupported on this RPC"})`,
        );
      }
      if (report.recommendedGasLimit) {
        console.log(`Recommended Gas Limit (+25% buffer): ${report.recommendedGasLimit}`);
      }
      console.log("");
      for (const c of report.checks) {
        console.log(`[${c.severity}] ${c.label}`);
        console.log(`       ${c.summary}`);
      }
    }

    if (report.verdict === "BLOCK") {
      process.exitCode = 1;
    }
  });

// ── 2. attribute ────────────────────────────────────────────────────────────
program
  .command("attribute")
  .description(
    "Parse receipts and N-1 vs N balances to attribute who paid gas for one or more tx hashes (read-only RPC)",
  )
  .argument("<txHashes...>", "One or more transaction hashes")
  .option("--rpc <url>", "RPC URL")
  .option(
    "--registry <address>",
    "SponsorRegistry address",
    process.env.SPONSOR_REGISTRY_ADDRESS || ATLANTIC_CONTRACTS.sponsorRegistry,
  )
  .option("--json", "Output JSON", false)
  .action(async (txHashes: string[], opts) => {
    const client = createPharosClient(opts.rpc);
    const results = [];
    let anyFailed = false;
    for (const hash of txHashes) {
      let res;
      try {
        res = await attributeTransactionFee(
          client,
          hash as Hex,
          getAddress(opts.registry),
        );
      } catch (err) {
        // L9: one bad hash must not abort attribution of the remaining hashes.
        anyFailed = true;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`\n=== ${hash} ===\nAttribution failed: ${msg}`);
        results.push({ txHash: hash, error: msg });
        continue;
      }
      results.push(res);
      if (!opts.json) {
        console.log(`\n=== ${res.txHash} ===`);
        console.log(`Classification: ${res.classification} (status=${res.status}, type=${res.txType ?? "n/a"})`);
        console.log(`Fee Bearer:     ${res.feeBearer}`);
        console.log(
          `Confidence:     ${res.evidenceConfidence} (evidence ${res.evidenceState}; sponsor trace ${res.traceAvailability})`,
        );
        console.log(`Reasons:        ${res.reasons.join(", ") || "none"}`);
        for (const conflict of res.conflicts) {
          console.log(`  ! ${conflict.detail}`);
        }
        console.log(
          `Gas & Fee:      ${res.gasUsed} gas @ ${formatGwei(res.effectiveGasPriceWei)} gwei = ${formatEther(res.totalFeeWei)} PROS`,
        );
        console.log(
          `Sender Delta:   ${res.senderOrdinaryDeltaWei !== null ? formatEther(res.senderOrdinaryDeltaWei) : "n/a"} PROS`,
        );
        console.log(
          `Vault Delta:    ${res.payerVaultDeltaWei !== null ? formatEther(res.payerVaultDeltaWei) : "n/a"} PROS`,
        );
        console.log(`Explorer:       ${res.explorerUrl}`);
        for (const n of res.reconciliationNotes) {
          console.log(`  * ${n}`);
        }
      }
    }
    if (opts.json) printJson(results);
    if (anyFailed) process.exitCode = 1;
  });

// ── 3. monitor ──────────────────────────────────────────────────────────────
program
  .command("monitor")
  .description(
    "Monitor SponsorRegistry vault balances, pending withdrawals, and tx runway (read-only RPC)",
  )
  .option(
    "--sponsors <addresses>",
    "Comma-separated sponsor addresses (defaults to ChallengeSponsor, TargetedSponsor & FaucetSponsor)",
  )
  .option("--rpc <url>", "RPC URL")
  .option("--watch", "Continuously poll", false)
  .option("--interval <seconds>", "Polling interval in seconds", "15")
  .option("--json", "Output JSON", false)
  .action(async (opts) => {
    const client = createPharosClient(opts.rpc);
    const sponsors: Array<{ address: Address; label?: string }> = opts.sponsors
      ? opts.sponsors
          .split(",")
          .map((s: string) => ({ address: getAddress(s.trim()) }))
      : [
          {
            address: ATLANTIC_CONTRACTS.challengeSponsor,
            label: "ChallengeSponsor",
          },
          {
            address: ATLANTIC_CONTRACTS.targetedSponsor,
            label: "TargetedSponsor",
          },
          {
            address: ATLANTIC_CONTRACTS.faucetSponsor,
            label: "FaucetSponsor",
          },
        ];

    const runOnce = async () => {
      const snaps = await snapshotSponsorPools({ client, sponsors });
      if (opts.json) {
        printJson(snaps);
      } else {
        for (const s of snaps) {
          console.log("\n" + formatPoolSnapshotText(s));
        }
      }
    };

    await runOnce();
    if (opts.watch) {
      const ms = Math.max(3, Number(opts.interval)) * 1000;
      while (true) {
        await new Promise((r) => setTimeout(r, ms));
        try {
          await runOnce();
        } catch (e) {
          console.error("Monitor poll error:", e);
        }
      }
    }
  });

// ── 4. decode ───────────────────────────────────────────────────────────────
program
  .command("decode")
  .description("Decode a raw EIP-2718 0x53 signed transaction envelope and recover sender")
  .argument("<rawHex>", "Raw 0x53 transaction hex")
  .action(async (rawHex: string) => {
    const decoded = decodeSponsoredTx(rawHex as Hex);
    const sender = await recoverSender(decoded);
    printJson({ sender, ...decoded });
  });

// ── 5. verify ───────────────────────────────────────────────────────────────
program
  .command("verify")
  .description(
    "Run the full on-chain boundary verification suite (Cases A, B, Account B control, optional Bonus C) and write submission reports",
  )
  .option("--dry-run", "Run read-only snapshots and preflight checks without broadcasting (defaults to separate reports/dry-run-* paths)", false)
  .option("--confirm-live", "Required for live mode: explicitly confirm broadcasting transactions and spending sponsor quota", false)
  .option("--rpc <url>", "RPC URL")
  .option("--out-md <path>", "Markdown report path (live default: reports/live-report.md; dry-run default: reports/dry-run-report.md)")
  .option("--out-json <path>", "JSON report path (live default: reports/live-report.json; dry-run default: reports/dry-run-report.json)")
  .option("--out-proof <path>", "Proof markdown path (live default: reports/live-proof.md; dry-run default: reports/dry-run-proof.md)")
  .action(async (opts) => {
    assertLiveConfirmation({ dryRun: Boolean(opts.dryRun), confirmLive: Boolean(opts.confirmLive) });
    const rpcUrl =
      opts.rpc || process.env.PHAROS_RPC_URL || PHAROS_ATLANTIC.publicRpcUrl;
    const client = createPharosClient(rpcUrl);

    const normalizeKey = (raw?: string): Hex | undefined => {
      if (!raw || !raw.trim()) return undefined;
      const trimmed = raw.trim();
      return (trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`) as Hex;
    };

    // Live reports get their own destinations: the historical v1.1.0 evidence
    // (SUBMISSION_PROOF.md, reports/verification-report.*) is never overwritten.
    const kind = opts.dryRun ? "dry-run" : "live";
    const resolvedOutMd = opts.outMd ?? `reports/${kind}-report.md`;
    const resolvedOutJson = opts.outJson ?? `reports/${kind}-report.json`;
    const resolvedOutProof = opts.outProof ?? `reports/${kind}-proof.md`;
    assertOutputsAreNotProtected([resolvedOutMd, resolvedOutJson, resolvedOutProof]);

    const report = await runBoundaryVerification({
      client,
      rpcUrl,
      sponsorRegistry: process.env.SPONSOR_REGISTRY_ADDRESS as Address | undefined,
      challengeSponsor: process.env.CHALLENGE_SPONSOR_ADDRESS as Address | undefined,
      targetedSponsor: process.env.TARGETED_SPONSOR_ADDRESS as Address | undefined,
      faucetSponsor: process.env.FAUCET_SPONSOR_ADDRESS as Address | undefined,
      targetApp: process.env.TARGET_APP_ADDRESS
        ? (process.env.TARGET_APP_ADDRESS as Address)
        : undefined,
      targetValidCalldata: process.env.TARGET_VALID_CALLDATA
        ? (process.env.TARGET_VALID_CALLDATA as Hex)
        : undefined,
      targetRevertCalldata: process.env.TARGET_REVERT_CALLDATA
        ? (process.env.TARGET_REVERT_CALLDATA as Hex)
        : undefined,
      accountAPrivateKey: normalizeKey(
        process.env.ACCOUNT_A_PRIVATE_KEY || process.env.PRIVATE_KEY_A,
      ),
      accountBPrivateKey: normalizeKey(
        process.env.ACCOUNT_B_PRIVATE_KEY || process.env.PRIVATE_KEY_B,
      ),
      accountCPrivateKey: normalizeKey(
        process.env.ACCOUNT_C_PRIVATE_KEY || process.env.PRIVATE_KEY_C,
      ),
      microPoolSponsor: process.env.MICRO_POOL_SPONSOR_ADDRESS
        ? (process.env.MICRO_POOL_SPONSOR_ADDRESS as Address)
        : undefined,
      microPoolAccount1Key: normalizeKey(
        process.env.MICRO_POOL_ACCOUNT_1_PRIVATE_KEY,
      ),
      microPoolAccount2Key: normalizeKey(
        process.env.MICRO_POOL_ACCOUNT_2_PRIVATE_KEY,
      ),
      dryRun: Boolean(opts.dryRun),
      reportMarkdownPath: resolvedOutMd,
      reportJsonPath: resolvedOutJson,
      submissionProofPath: resolvedOutProof,
    });

    const counts = report.summary.statusCounts;
    console.log(
      `\nVerification (${report.mode}) complete: PASS ${counts?.PASS ?? 0} · FAIL ${counts?.FAIL ?? 0} · INCONCLUSIVE ${counts?.INCONCLUSIVE ?? 0} · NOT_EXECUTED ${counts?.NOT_EXECUTED ?? 0} — ${report.summary.totalCases} case(s).`,
    );
    console.log(`Markdown report:  ${resolvedOutMd}`);
    console.log(`JSON report:      ${resolvedOutJson}`);
    console.log(`Proof document:   ${resolvedOutProof}`);
    if (report.summary.passedCases < report.summary.totalCases) {
      process.exitCode = 1;
    }
  });

// ── 5b. verify-historical ───────────────────────────────────────────────────
program
  .command("verify-historical")
  .description(
    "Re-verify the historical boundary transactions with the current code (read-only RPC by default; pass --offline to replay the recorded fixture without querying an RPC). Keyless; never broadcasts, never spends quota, never rewrites historical evidence",
  )
  .option("--offline", "Replay the version-controlled chain-evidence fixture instead of querying an RPC (the chain is NOT queried; labelled OFFLINE_REPLAY)", false)
  .option("--rpc <url>", "RPC URL (read-only)")
  .option("--out-json <path>", "JSON report path (default: reports/historical-verification.json; offline: reports/historical-replay.json)")
  .option("--out-md <path>", "Markdown report path (default: reports/historical-verification.md; offline: reports/historical-replay.md)")
  .option("--write-fixture <path>", "Online only: record the read-only RPC responses as a chain-evidence fixture at this path")
  .action(async (opts) => {
    try {
      process.exitCode = await runHistoricalVerification({
        offline: Boolean(opts.offline),
        rpcUrl: opts.rpc || process.env.PHAROS_RPC_URL,
        outJson: opts.outJson,
        outMd: opts.outMd,
        writeFixture: opts.writeFixture,
      });
    } catch (err) {
      console.error(
        `Historical verification error: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = HISTORICAL_EXIT.ERROR;
    }
  });

// ── 6. budget ───────────────────────────────────────────────────────────────
program
  .command("budget")
  .description(
    "Read ChallengeSponsor remainingBudgetWei and ordinary PROS balance for one or more wallet addresses (read-only RPC)",
  )
  .argument("<addresses...>", "One or more wallet addresses")
  .option(
    "--sponsor <address>",
    "ChallengeSponsor-compatible contract address",
    process.env.CHALLENGE_SPONSOR_ADDRESS || ATLANTIC_CONTRACTS.challengeSponsor,
  )
  .option("--rpc <url>", "RPC URL")
  .option("--json", "Output JSON", false)
  .action(async (addresses: string[], opts) => {
    const client = createPharosClient(opts.rpc);
    const sponsor = getAddress(opts.sponsor);
    const block = await client.getBlock({ blockTag: "latest" });
    const rows = [];
    for (const rawAddr of addresses) {
      const address = getAddress(rawAddr);
      // Every field of a row is read at the reported block (not several `latest` reads).
      const [nonce, ordinaryBalanceWei, remainingBudgetWei, granted] =
        await Promise.all([
          client.getTransactionCount({ address, blockNumber: block.number }),
          client.getBalance({ address, blockNumber: block.number }),
          client
            .readContract({
              address: sponsor,
              abi: CHALLENGE_SPONSOR_ABI,
              functionName: "remainingBudgetWei",
              args: [address],
              blockNumber: block.number,
            })
            .catch(() => null),
          client
            .readContract({
              address: sponsor,
              abi: CHALLENGE_SPONSOR_ABI,
              functionName: "granted",
              args: [address],
              blockNumber: block.number,
            })
            .catch(() => null),
        ]);
      rows.push({
        address,
        blockNumber: block.number,
        nonce,
        ordinaryBalanceWei,
        ordinaryBalancePros: formatEther(ordinaryBalanceWei),
        remainingBudgetWei,
        remainingBudgetPros:
          remainingBudgetWei !== null ? formatEther(remainingBudgetWei) : null,
        granted,
      });
    }
    if (opts.json) {
      printJson(rows);
    } else {
      console.log(`\nChallengeSponsor (${sponsor}) @ block #${block.number}:`);
      for (const r of rows) {
        console.log(
          `  ${r.address} | nonce=${r.nonce} | balance=${r.ordinaryBalancePros} PROS | budget=${r.remainingBudgetPros !== null ? `${r.remainingBudgetPros} PROS` : "unknown (sponsor has no remainingBudgetWei)"} (granted=${r.granted === null ? "unknown" : r.granted})`,
        );
      }
    }
  });

// ── 7. secret-scan ──────────────────────────────────────────────────────────
program
  .command("secret-scan")
  .description(
    "Scan workspace files (excluding .env and node_modules) for leaked private keys before committing or submitting",
  )
  .option("--dir <path>", "Root directory to scan", process.cwd())
  .option("--json", "Output JSON", false)
  .action(async (opts) => {
    const result = await scanWorkspaceForSecrets(opts.dir);
    if (opts.json) {
      printJson(result);
    } else if (result.passed) {
      console.log(
        `SECRET_SCAN PASS: 0 leaked secrets across ${result.filesScanned} tracked files (${result.warnings.length} warning(s)).`,
      );
      for (const w of result.warnings) {
        console.warn(`  [WARN] ${w.file}: ${w.reason}`);
      }
    } else {
      console.error(
        `SECRET_SCAN FAIL: ${result.findings.length} potential leak(s) found:`,
      );
      for (const f of result.findings) {
        console.error(`  - ${f.file}: ${f.reason}`);
      }
    }
    if (!result.passed) {
      process.exitCode = 1;
    }
  });

const isMainModule =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]!).href;

if (isMainModule) {
  program.parseAsync(process.argv).catch((err) => {
    console.error("Error:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
