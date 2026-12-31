// scripts/gen-third-party-notices.mjs —— 从 package-lock.json 生成 THIRD_PARTY_NOTICES.md
// 用法：npm run notices:gen
// 说明：列出全部已安装第三方包的名称、版本与许可协议，供 W0「uni-app 许可与插件核查」与发版合规使用。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const pkgs = lock.packages ?? {};

const byLicense = new Map();
for (const [key, meta] of Object.entries(pkgs)) {
  if (!key.includes("node_modules/")) continue;
  if (meta.link) continue;
  const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  const version = meta.version ?? "unknown";
  let license = meta.license ?? "UNKNOWN";
  if (license === "UNKNOWN") {
    // package-lock 个别条目缺 license 字段，回退读 node_modules 内 package.json
    const pkgJson = join(root, key, "package.json");
    if (existsSync(pkgJson)) {
      try {
        const pj = JSON.parse(readFileSync(pkgJson, "utf8"));
        license = pj.license ?? pj.licenses?.[0]?.type ?? "UNKNOWN";
      } catch {
        /* 保留 UNKNOWN */
      }
    }
  }
  if (!byLicense.has(license)) byLicense.set(license, []);
  byLicense.get(license).push(`${name}@${version}`);
}

const total = [...byLicense.values()].reduce((n, arr) => n + arr.length, 0);
const lines = [
  "# THIRD_PARTY_NOTICES",
  "",
  "> 本文件由 `npm run notices:gen`（`scripts/gen-third-party-notices.mjs`）根据 `package-lock.json` 自动生成，请勿手改。",
  "> 覆盖范围：当前仓库 `node_modules` 中的第三方 npm 包；新增/升级依赖后须重新生成并提交。",
  "> uni-app 开源包（`@dcloudio/*`，Apache-2.0）已随 `apps/mini` 纳入 npm 依赖；DCloud 闭源 Runtime 与插件市场插件不在 npm 依赖内，单独核查见 `docs/w0-evidence/03-uni-app许可与插件核查.md`。",
  "",
  `- 生成时间：${new Date().toISOString().slice(0, 10)}`,
  `- 第三方包总数：${total}`,
  "",
  "## 许可分布",
  "",
  "| 许可协议 | 包数量 |",
  "|---|---|",
  ...[...byLicense.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([lic, arr]) => `| ${lic.replace(/\|/g, "\\|")} | ${arr.length} |`),
  "",
  "## 按许可列出的包清单",
  "",
];

for (const [lic, arr] of [...byLicense.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  lines.push(`### ${lic}（${arr.length}）`, "", arr.sort().join("、"), "");
}

writeFileSync(join(root, "THIRD_PARTY_NOTICES.md"), lines.join("\n"), "utf8");
console.log(`THIRD_PARTY_NOTICES.md 已生成：${total} 个包，${byLicense.size} 种许可`);
