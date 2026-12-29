#!/usr/bin/env node
/**
 * Zero-leak static & git-history scanner for orange-peek-mcp.
 *
 * Scans ALL tracked/working files (including this script) plus full git
 * history (`git log -p --all`) when run inside a git repository.
 *
 * Checks for:
 * - Private/public IPv4 literals (excluding RFC5737 & loopback)
 * - API keys, tokens, private keys, or secrets
 * - Local developer home paths
 * - Forbidden proprietary identifiers matched strictly by SHA-256 hash
 *   so this scanner itself never embeds confidential strings verbatim.
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(process.cwd());
const SKIP_DIRS = new Set(["node_modules", ".git", "dist"]);
const SKIP_FILES = new Set(["package-lock.json"]);

// Generic credential & local-path regexes (no confidential literals).
const REGEX_CHECKS = [
  { name: "private-key-block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "live-api-key", re: /\bopk_live_[A-Za-z0-9_-]{16,}\b/ },
  { name: "admin-key", re: /\bopadm_[A-Za-z0-9_-]{12,}\b/ },
  { name: "host-token", re: /\bhsttok_[A-Za-z0-9_-]{12,}\b/ },
  { name: "local-macos-path", re: /\/Users\/[A-Za-z0-9._-]+/ },
  { name: "local-linux-path", re: /\/home\/[A-Za-z0-9._-]+/ },
  { name: "openai-style-secret", re: /\bsk-[A-Za-z0-9_-]{24,}\b/ },
];

// SHA-256 hashes of forbidden proprietary/infrastructure identifiers (lowercased).
const FORBIDDEN_TOKEN_HASHES = new Set([
  "0476ff928c75ee44993c70eeb3c26c4c07a17a11b9d601f50be0acd71e3642fe",
  "05cdbd5dd92e71a586dbb9dd6d6145f5919bd49511803f17172c3efc7e464619",
  "0d164ba2472290f2b367e6d3e76324747d367961b0c5f4821fddceabf7521f83",
  "1871ec8d10cf31957a43bbd802097a499e36a6032e6c5040c233ae7a7d6ff2b3",
  "226a51fbf2d4196e85b98df7d70474981735246074568f4a3e9c251bbe93a963",
  "2573177a972fff17e4a70a41d5647ad54bf85a028075dcf74ce02c8daaaa36ae",
  "37f81629b6b41ee680174ff56b98dd610f66da5d1bd5dfe150c8a9ceb093ccc6",
  "4b23712e6ea957790a8b2a2fce01f8a6d19f1f4767fcad266ebe48881007590a",
  "67a589696a0e5d253fe4335cfcd2684552326919f2dbcc326451f57e3e027047",
  "67aa9c080cf954eaad8bddfe2159fbcfcc6152da7efa38130661060685bce0b0",
  "6bbc2540133a7e3f3d2cccf15c303bd42c6acb69e4a46d717c3b1ace883bf8e6",
  "8ae2b4a01586dc127a7812a266c24b1f33aefb56fd60e21c319356d50aea1679",
  "a349d6d808936dedfe35146a1aea5baefe4e88d8dc68d81a0f94f58e99cf42f3",
  "c1c2c9ba335d547cea913ea52e8e1d624758bf1a650b58931dd6f104fab28b42",
  "d2eaa5763f54e6a4d7fc88dc231a7112b8b3c3147ede2c30e3aeb5e47710e8a3",
  "e052da6edd8dc3c133a0cf3f8c6d6410ff16538c74b3bd11e89cd06377c62071",
  "e8936739e9a5689dfae09224537754cd10020b1e1b123e42886ec4a6b4109d67",
  "ff74337b258b4e9ee70e83559e7ac1d7474073ec9d27d255136f0e78b68ae425",
]);

const SAFE_IPV4_PREFIXES = ["127.", "0.", "192.0.2.", "198.51.100.", "203.0.113."];
const IPV4_RE = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function scanText(source, text, findings) {
  for (const chk of REGEX_CHECKS) {
    if (chk.re.test(text)) {
      findings.push({ source, rule: chk.name });
    }
  }

  let m;
  IPV4_RE.lastIndex = 0;
  while ((m = IPV4_RE.exec(text)) !== null) {
    const ip = m[0];
    const parts = m.slice(1).map(Number);
    if (parts.some((n) => n > 255)) continue;
    if (SAFE_IPV4_PREFIXES.some((p) => ip.startsWith(p))) continue;
    findings.push({ source, rule: `ipv4-literal:${ip}` });
  }

  const words = text.toLowerCase().match(/[a-z0-9_.-]{5,}/g) || [];
  const seen = new Set();
  for (const w of words) {
    if (seen.has(w)) continue;
    seen.add(w);
    const h = crypto.createHash("sha256").update(w).digest("hex");
    if (FORBIDDEN_TOKEN_HASHES.has(h)) {
      findings.push({ source, rule: "forbidden-proprietary-identifier" });
    }
  }
}

const findings = [];
const allFiles = walk(ROOT);
let scannedFiles = 0;
let skippedFiles = 0;

for (const file of allFiles) {
  const rel = path.relative(ROOT, file);
  if (SKIP_FILES.has(rel)) {
    skippedFiles += 1;
    continue;
  }
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) {
    skippedFiles += 1;
    continue;
  }
  scannedFiles += 1;
  scanText(rel, buf.toString("utf8"), findings);
}

let historyScanned = false;
if (fs.existsSync(path.join(ROOT, ".git"))) {
  try {
    const log = execFileSync("git", ["log", "-p", "--all", "--no-color"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    historyScanned = true;
    scanText("git-history", log, findings);
  } catch {
    // Non-fatal if repository has no commits yet.
  }
}

if (findings.length > 0) {
  console.error("LEAK CHECK FAILED:");
  for (const f of findings) {
    console.error(`  - ${f.source}: ${f.rule}`);
  }
  process.exit(1);
}

console.log(
  `Leak check passed (${scannedFiles} files scanned, ${skippedFiles} skipped, git-history: ${historyScanned ? "scanned" : "n/a"}, 0 findings).`,
);
