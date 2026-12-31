#!/usr/bin/env node
// 生产依赖漏洞审计摘要（只读）：本地 `npm run audit:report` / `npm run audit:check` / CI `audit-upgrade`。
// 模式：
//   audit:report            只输出报告，exit 0（CI 摘要用）
//   --strict / AUDIT_STRICT=true   硬门禁：存在任何 critical/high 即 exit 1（当前已清零，audit:check 默认启用）
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const args = new Set(process.argv.slice(2));
const strict = args.has("--strict") || process.env.AUDIT_STRICT === "true";

function runAudit() {
  const isWin = process.platform === "win32";
  const r = spawnSync(isWin ? "npm.cmd" : "npm", ["audit", "--omit=dev", "--json"], {
    encoding: "utf8",
    shell: isWin,
    maxBuffer: 64 * 1024 * 1024,
  });
  try {
    return JSON.parse(r.stdout);
  } catch {
    console.error("npm audit 输出无法解析（检查网络/registry）：", (r.stderr ?? "").slice(0, 500));
    process.exit(2);
  }
}

function severeEntries(report) {
  return Object.entries(report.vulnerabilities ?? {})
    .filter(([, x]) => x.severity === "critical" || x.severity === "high")
    .sort((a, b) => (a[1].severity === b[1].severity ? 0 : a[1].severity === "critical" ? -1 : 1));
}

function fixHint(fix) {
  if (fix === true) return "可自动修复（npm audit fix）";
  if (fix && typeof fix === "object" && fix.name && fix.version) {
    return `需升级 ${fix.name}@${fix.version}${fix.isSemVerMajor ? "（major，破坏性）" : ""}`;
  }
  if (fix && typeof fix === "object") return "需 major 升级（破坏性）";
  return "无修复版本";
}

function cell(s) {
  return String(s).replaceAll("|", "\\|");
}

function render(report) {
  const v = report.metadata?.vulnerabilities ?? {};
  const severe = severeEntries(report);
  const lines = [
    "## npm audit（--omit=dev）",
    "",
    `总计 **${v.total ?? 0}** 个：critical ${v.critical ?? 0} / high ${v.high ?? 0} / moderate ${v.moderate ?? 0} / low ${v.low ?? 0}`,
    "",
  ];
  if (severe.length === 0) {
    lines.push("无 critical / high 漏洞。");
    return lines.join("\n");
  }
  lines.push("| 级别 | 包 | 影响范围 | 修复建议 |", "|---|---|---|---|");
  for (const [name, x] of severe) {
    lines.push(`| ${x.severity} | \`${cell(name)}\` | ${cell(x.range)} | ${cell(fixHint(x.fixAvailable))} |`);
  }
  return lines.join("\n");
}

const report = runAudit();
const md = render(report);
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);

const v = report.metadata?.vulnerabilities ?? {};
if (strict && (v.critical ?? 0) + (v.high ?? 0) > 0) {
  console.error(`严格模式：仍有 ${v.critical ?? 0} critical / ${v.high ?? 0} high 漏洞`);
  process.exit(1);
}
