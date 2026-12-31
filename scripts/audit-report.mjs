#!/usr/bin/env node
// 生产依赖漏洞审计摘要（只读）：本地 `npm run audit:report` / `npm run audit:check` / CI `audit-upgrade`。
// 模式：
//   audit:report            只输出报告，exit 0（CI 摘要用）
//   audit:check             硬门禁：critical/high 必须全部在 scripts/audit-baseline.json 豁免清单内，否则 exit 1
//   --strict / AUDIT_STRICT=true   更严格：存在任何 critical/high 即 exit 1（漏洞清零后启用）
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const args = new Set(process.argv.slice(2));
const strict = args.has("--strict") || process.env.AUDIT_STRICT === "true";
const check = args.has("--check");
const BASELINE_PATH = fileURLToPath(new URL("./audit-baseline.json", import.meta.url));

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

function loadBaseline() {
  if (!existsSync(BASELINE_PATH)) return { allow: [] };
  const parsed = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
  return { allow: Array.isArray(parsed.allow) ? parsed.allow : [] };
}

function checkBaseline(report) {
  const severe = severeEntries(report);
  const { allow } = loadBaseline();
  const allowed = new Set(allow);
  const unexpected = severe.filter(([name]) => !allowed.has(name));
  const stale = allow.filter((name) => !severe.some(([n]) => n === name));
  if (stale.length > 0) console.log(`基线可移除（当前已不再报）：${stale.join(", ")}`);
  if (unexpected.length > 0) {
    console.error(`audit 门禁失败：新增 ${unexpected.length} 个未豁免的 critical/high：`);
    for (const [name, x] of unexpected) console.error(` - ${x.severity} ${name}（${x.range}）`);
    process.exit(1);
  }
  console.log(`audit 门禁通过：critical/high 共 ${severe.length} 个，均在基线豁免内（${allow.length} 项）`);
}

const report = runAudit();
const md = render(report);
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);

if (check) checkBaseline(report);

const v = report.metadata?.vulnerabilities ?? {};
if (strict && (v.critical ?? 0) + (v.high ?? 0) > 0) {
  console.error(`严格模式：仍有 ${v.critical ?? 0} critical / ${v.high ?? 0} high 漏洞`);
  process.exit(1);
}
