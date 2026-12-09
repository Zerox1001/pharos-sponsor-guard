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
      }
    }
  }

  await walk(rootDir);

  return {
    passed: findings.length === 0,
    filesScanned,
    findings,
  };
}
