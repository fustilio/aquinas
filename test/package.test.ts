import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { VERSION } from "../scripts/lib.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

test("every manifest carries the same version and description", () => {
  const all = ["package.json", ".claude-plugin/plugin.json", ".cursor-plugin/plugin.json"].map((f) => JSON.parse(read(f)));
  for (const m of all) { assert.equal(m.version, VERSION); assert.equal(m.description, all[0].description); }
});

test("each skill names itself and points at a CLI that exists", () => {
  for (const s of ["prudence", "justice", "fortitude", "temperance"]) {
    const text = read(`skills/${s}/SKILL.md`);
    assert.match(text, new RegExp(`^---\\nname: ${s}\\n`));
    assert.ok(fs.existsSync(path.join(ROOT, "skills", s, "../../scripts/aquinas.ts")));
    assert.ok(text.includes("${CLAUDE_PLUGIN_ROOT}/scripts/aquinas.ts"));
  }
});

/** Later parts join this list: magnanimity, for example, belongs to fortitude. */
const PARTS = { circumspection: "prudence", perseverance: "fortitude" };
test("each part of a virtue lives in that virtue's skill, and prudence says when to use it", () => {
  for (const [part, virtue] of Object.entries(PARTS)) {
    assert.ok(fs.existsSync(path.join(ROOT, "scripts", `${part}.ts`)));
    assert.ok(!fs.existsSync(path.join(ROOT, "skills", part)), `${part} is a part of ${virtue}, not a skill of its own`);
    assert.match(read(`skills/${virtue}/SKILL.md`), new RegExp(`^#+ ${part}$`, "im"));
    assert.match(read("skills/prudence/SKILL.md"), new RegExp(`^\\| \\*\\*${part}\\*\\* \\| ${virtue} \\|`, "im"));
  }
});

test("every rule the code can raise is documented", () => {
  const docs = read("docs/findings.md");
  const code = ["temperance", "justice", "fortitude", ...Object.keys(PARTS)].flatMap((t) => {
    const src = read(`scripts/${t}.ts`);
    return [...src.matchAll(new RegExp(`"(${t}/[a-z-]+)"`, "g")), ...src.matchAll(/\bask\("([a-z-]+)"/g)].map(([, rule = ""]) => (rule.includes("/") ? rule : `${t}/${rule}`));
  });
  for (const [, rule = ""] of read("scripts/aquinas.ts").matchAll(/finding\("(prudence\/[a-z-]+)"/g)) code.push(rule);
  assert.ok(code.length > 14 && code.includes("prudence/unjudged-commits"));
  for (const rule of new Set(code)) assert.ok(docs.includes(`\`${rule}\``), `${rule} is missing from docs/findings.md`);
});
