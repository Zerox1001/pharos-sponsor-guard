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
  /**
   * Deprecated: unexplained 32-byte hex literals are now blocking findings in
   * every file type (docs included). Always empty; retained for API compatibility.
   */
  warnings: SecretFinding[];
  /** Whether a local `.env` was loaded for configured-key cross-checking. False on a fresh clone without `.env`. */
  configuredSecretsLoaded: boolean;
}

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);
const IGNORED_FILES = new Set([".env", ".env.local"]);
/**
 * Public 32-byte values that no key name identifies (signature components of
 * sent transactions, event topics), reviewed by hand. One `<0x…64 hex>` per
 * line; `#` starts a comment. Only the exact listed values are accepted.
 */
const REVIEWED_HEX_FILE = join("evidence", "reviewed-hex.txt");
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

/** Broader key-name assignment: `privateKey =`, `"secret_key":`, `senderPrivateKey:` etc. The optional closing quote covers JSON keys. */
const GENERIC_KEY_ASSIGNMENT =
  /\b\w*(?:private|secret)[_]?key\w*["']?\s*[:=]\s*["']?(0x[0-9a-fA-F]{64}|[0-9a-fA-F]{64})/gi;

/** Obviously-dummy repeated-pattern keys (`0x1111…`, `0xabab…`, `0x0123456789abcdef…`) used as test fixtures. */
function isDummyKeyHex(hex: string): boolean {
  const bare = hex.toLowerCase().replace(/^0x/, "");
  return (
    /^([0-9a-f])\1{63}$/.test(bare) ||
    /^([0-9a-f]{2})\1{31}$/.test(bare) ||
    /^([0-9a-f]{8})\1{7}$/.test(bare) ||
    /^([0-9a-f]{16})\1{3}$/.test(bare)
  );
}

const STANDALONE_HEX_64 = /\b0x[0-9a-fA-F]{64}\b/g;

/** Only test-vector fixtures and protocol constants are exempt from standalone 32-byte hex warnings. */
const HEX_WARNING_ALLOWLIST_PATHS = [
  /^tests\//,
  /^src\/protocol\/constants\.ts$/,
];

function isKnownSafeHexContext(content: string, matchIndex: number, literal: string): boolean {
  if (/^0x0{63}[01]$/i.test(literal)) return true;
  // Inspect only the immediate prefix before this exact literal (never the whole line)
  const immediatePrefix = content
    .slice(Math.max(0, matchIndex - 32), matchIndex)
    .toLowerCase();

  return (
    /\/tx\/$/.test(immediatePrefix) ||
    /"(?:txhash|transactionhash|blockhash|manifestsha256)"\s*:\s*"$/.test(immediatePrefix) ||
    /\*\*tx hash:\*\*\s*\[`$/.test(immediatePrefix) ||
    /target_(?:valid|revert)_calldata\s*=\s*$/.test(immediatePrefix) ||
    /0xa444f5e9$/.test(immediatePrefix) ||
    /secp256k1_[a-z_]*\s*=\s*$/.test(immediatePrefix)
  );
}

/** The hand-reviewed public values of `evidence/reviewed-hex.txt`; empty when the file is absent. */
async function loadReviewedHex(rootDir: string): Promise<Set<string>> {
  try {
    const raw = await readFile(join(rootDir, REVIEWED_HEX_FILE), "utf8");
    return new Set(
      raw
        .split(/\r?\n/)
        .map((line) => line.split("#")[0]!.trim().toLowerCase())
        .filter((line) => /^0x[0-9a-f]{64}$/.test(line)),
    );
  } catch {
    return new Set();
  }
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
 * for leaked private key values or hardcoded key assignments.
 *
 * Two passes: first collect every known public hash (JSON `txHash`,
 * `transactionHash` and `blockHash` fields plus `/tx/<hash>` explorer URLs
 * across all scanned files) and the hand-reviewed values, then flag any
 * unexplained 32-byte hex literal outside those — in code AND docs (M3 fix:
 * docs are no longer warning-only). Literals belonging to the known-hash sets
 * are safe in any position (e.g. README boundary tables). The reviewed list
 * only exempts a standalone literal: the private-key assignment checks below
 * run regardless of it.
 */
export async function scanWorkspaceForSecrets(
  rootDir: string,
): Promise<SecretScanResult> {
  const configuredSecrets = await loadLocalEnvSecrets(rootDir);
  const reviewedHex = await loadReviewedHex(rootDir);
  const findings: SecretFinding[] = [];
  const warnings: SecretFinding[] = [];
  const files: Array<{ relPath: string; content: string }> = [];

  async function collect(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        await collect(join(dir, entry.name));
        continue;
      }
      if (IGNORED_FILES.has(entry.name)) continue;
      if (!isTextCandidate(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      const relPath = relative(rootDir, fullPath).replace(/\\/g, "/");
      const content = await readFile(fullPath, "utf8").catch(() => "");
      files.push({ relPath, content });
    }
  }

  await collect(rootDir);

  const knownHashes = new Set<string>();
  for (const { content } of files) {
    for (const m of content.matchAll(
      /"(?:txhash|transactionhash|blockhash)"\s*:\s*"(0x[0-9a-fA-F]{64})"/gi,
    )) {
      knownHashes.add(m[1]!.toLowerCase());
    }
    for (const m of content.matchAll(/\/tx\/(0x[0-9a-fA-F]{64})\b/gi)) {
      knownHashes.add(m[1]!.toLowerCase());
    }
  }

  for (const { relPath, content } of files) {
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
    }

    GENERIC_KEY_ASSIGNMENT.lastIndex = 0;
    let generic: RegExpExecArray | null;
    let genericHit = false;
    while ((generic = GENERIC_KEY_ASSIGNMENT.exec(content)) !== null) {
      if (!isDummyKeyHex(generic[1]!)) {
        genericHit = true;
        break;
      }
    }
    if (genericHit) {
      findings.push({
        file: relPath,
        reason: "Contains a 32-byte hex assigned to a private/secret key name",
      });
    }

    if (!HEX_WARNING_ALLOWLIST_PATHS.some((re) => re.test(relPath))) {
      STANDALONE_HEX_64.lastIndex = 0;
      let suspiciousCount = 0;
      let m: RegExpExecArray | null;
      while ((m = STANDALONE_HEX_64.exec(content)) !== null) {
        const literal = m[0];
        const lowerHex = literal.toLowerCase();
        if (knownHashes.has(lowerHex) || reviewedHex.has(lowerHex)) continue;
        if (!isKnownSafeHexContext(content, m.index, literal)) {
          suspiciousCount++;
        }
      }
      if (suspiciousCount > 0) {
        findings.push({
          file: relPath,
          reason: `Contains ${suspiciousCount} unexplained 32-byte hex literal(s) outside txHash/explorer context — verify none is a private key`,
        });
      }
    }
  }

  return {
    passed: findings.length === 0,
    filesScanned: files.length,
    findings,
    warnings,
    configuredSecretsLoaded: configuredSecrets.length > 0,
  };
}
