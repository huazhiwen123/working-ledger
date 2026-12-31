// scripts/check-prompts.mjs —— 提示词的最小体检，防止模板被“简化”到不可用（规范代码 4-2）
import { readdir, readFile } from "node:fs/promises";

const REQUIRED = ["【任务】", "【产出】", "【验收】", "【禁止】"];
const files = (await readdir("prompts")).filter((f) => /^P\d\d-.*\.md$/.test(f));
let bad = 0;
for (const f of files) {
  const txt = await readFile(`prompts/${f}`, "utf8");
  const missing = REQUIRED.filter((k) => !txt.includes(k));
  if (missing.length) { console.error(`${f} 缺少：${missing.join("、")}`); bad++; }
}
if (bad) process.exit(1);
console.log(`prompts ok: ${files.length} 个模板`);
