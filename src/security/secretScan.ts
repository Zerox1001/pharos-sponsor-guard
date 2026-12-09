import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

export interface SecretFinding {
  file: string;
  reason: string;
}

export interface SecretScanResult {
  passed: boolean;
  filesScanned: number;
  findings: SecretFinding[];
  /** Non-blocking warnings for standalone 64-hex strings outside known tx-hash / test-vector files. */
  warnings: SecretFinding[];
}

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);
const IGNORED_FILES = new Set([".env", ".env.local"]);
const TEXT_EXTS = new Set([
  ".ts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".yml",
  ".yaml",
  ".txt",
  ".env",
  ".example",
  ".sh",
]);

const HARDCODED_KEY_ASSIGNMENT =
  /(PRIVATE_KEY_[A-Z0-9_]*|ACCOUNT_[A-Z0-9_]*_PRIVATE_KEY|MICRO_POOL_[A-Z0-9_]*_KEY)\s*[:=]\s*["']?(0x)?[0-9a-fA-F]{64}["']?/;

const STANDALONE_HEX_64 = /\b0x[0-9a-fA-F]{64}\b/g;

/** Only test-vector fixtures and protocol constants are exempt from standalone 32-byte hex warnings. */
const HEX_WARNING_ALLOWLIST_PATHS = [
  /^tests\//,
  /^src\/protocol\/constants\.ts$/,
];

function isKnownSafeHexContext(content: string, matchIndex: number, literal: string): boolean {
  if (/^0x0{63}[01]$/i.test(literal)) return true;
  const lineStart = content.lastIndexOf("\n", matchIndex) + 1;
  const lineEndIdx = content.indexOf("\n", matchIndex);
  const line = content
    .slice(lineStart, lineEndIdx === -1 ? content.length : lineEndIdx)
    .toLowerCase();
  const prefix = content.slice(Math.max(0, matchIndex - 48), matchIndex).toLowerCase();

  return (
    prefix.includes("/tx/") ||
    prefix.includes("txhash") ||
    prefix.includes("transactionhash") ||
    prefix.includes("blockhash") ||
    prefix.includes("secp256k1") ||
    prefix.includes("0xa444f5e9") ||
    line.includes("pharosscan.xyz/tx/") ||
    line.includes('"txhash"') ||
    line.includes('"transactionhash"') ||
    line.includes('"blockhash"') ||
    line.includes("**tx hash:**") ||
    line.includes("target_valid_calldata") ||
    line.includes("target_revert_calldata")
  );
}

function isTextCandidate(name: string): boolean {
  if (name.startsWith(".env.")) return true;
  const dot = name.lastIndexOf(".");
  if (dot === -1) return false;
  return TEXT_EXTS.has(name.slice(dot).toLowerCase());
}

/**
 * Extracts configured 32-byte private keys from a local `.env` file (if present)
 * so the scanner can verify none of their values ever leaked into tracked files.
 */
async function loadLocalEnvSecrets(rootDir: string): Promise<string[]> {
  try {
    const raw = await readFile(join(rootDir, ".env"), "utf8");
    const secrets: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!/PRIVATE_KEY/i.test(line)) continue;
      const idx = line.indexOf("=");
      if (idx === -1) continue;
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      if (/^(0x)?[0-9a-fA-F]{64}$/.test(val)) {
        secrets.push(val.toLowerCase());
        if (val.toLowerCase().startsWith("0x")) {
          secrets.push(val.slice(2).toLowerCase());
        }
      }
    }
    return secrets;
  } catch {
    return [];
  }
}

/**
 * Recursively scans a workspace (excluding `.env`, `node_modules/`, `dist/`, `.git/`)
 * for leaked private key values or hardcoded `PRIVATE_KEY_*` hex assignments.
 */
export async function scanWorkspaceForSecrets(
  rootDir: string,
): Promise<SecretScanResult> {
  const configuredSecrets = await loadLocalEnvSecrets(rootDir);
  const findings: SecretFinding[] = [];
  const warnings: SecretFinding[] = [];
  let filesScanned = 0;

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name));
        continue;
      }
      if (IGNORED_FILES.has(entry.name)) continue;
      if (!isTextCandidate(entry.name)) continue;

      const fullPath = join(dir, entry.name);
      const relPath = relative(rootDir, fullPath).replace(/\\/g, "/");
      const content = await readFile(fullPath, "utf8").catch(() => "");
      filesScanned++;

      const lower = content.toLowerCase();
      for (const secret of configuredSecrets) {
        if (lower.includes(secret)) {
          findings.push({
            file: relPath,
            reason: "Matches a private key configured in local .env",
          });
          break;
        }
      }

      if (HARDCODED_KEY_ASSIGNMENT.test(content)) {
        findings.push({
          file: relPath,
          reason: "Contains hardcoded 32-byte PRIVATE_KEY hex assignment",
        });
      } else if (!HEX_WARNING_ALLOWLIST_PATHS.some((re) => re.test(relPath))) {
        STANDALONE_HEX_64.lastIndex = 0;
        let suspiciousCount = 0;
        let m: RegExpExecArray | null;
        while ((m = STANDALONE_HEX_64.exec(content)) !== null) {
          if (!isKnownSafeHexContext(content, m.index, m[0])) {
            suspiciousCount++;
          }
        }
        if (suspiciousCount > 0) {
          warnings.push({
            file: relPath,
            reason: `Contains ${suspiciousCount} standalone 32-byte hex literal(s) outside txHash/explorer context — verify none is a private key`,
          });
        }
      }
    }
  }

  await walk(rootDir);

  return {
    passed: findings.length === 0,
    filesScanned,
    findings,
    warnings,
  };
}
