import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { root, layout, directoryInventory } from "./repository-layout.mjs";
const errors = [];
for (const entry of readdirSync(root,{withFileTypes:true})) {
  if (entry.name === ".git" || entry.name.startsWith(".env") || /^\.next(?:-|$)/.test(entry.name)) continue;
  if (entry.isDirectory() ? !layout.roots[entry.name] && !layout.disposablePaths.includes(entry.name) : !layout.rootFiles.includes(entry.name)) {
    errors.push(`根目录未分类：${entry.name}`);
  }
}
for (const entry of readdirSync(resolve(root,"scripts"),{withFileTypes:true})) {
  if (entry.isDirectory() ? !layout.scriptGroups.includes(entry.name) : !layout.scriptEntrypoints.includes(entry.name)) errors.push(`脚本未分类：scripts/${entry.name}`);
}
for (const entry of readdirSync(resolve(root,"tests"),{withFileTypes:true})) {
  if (entry.isDirectory() ? !layout.testGroups.includes(entry.name) : entry.name !== "导读.md") errors.push(`测试未分类：tests/${entry.name}`);
}
for (const area of ["scripts","docker","services"]) {
  function visit(directory) {
    for (const entry of readdirSync(directory,{withFileTypes:true})) {
      if (entry.name === "__pycache__") continue;
      const file=resolve(directory,entry.name);
      if (entry.isDirectory()) visit(file);
      else if (/^(?:test[-_]|.*\.test\.)/.test(entry.name)) errors.push(`测试应归入 tests：${file}`);
    }
  }
  visit(resolve(root,area));
}
assert.ok(!existsSync(resolve(root,"public/test")),"测试样本不能置于 public/test");
assert.ok(!existsSync(resolve(root,".planning")),"工作记录统一归档，禁止恢复 .planning");
assert.ok(!layout.disposablePaths.some(path => layout.protectedPaths.some(protectedPath => protectedPath === path || protectedPath.startsWith(path+"/"))),"清理登记覆盖了持久数据");
assert.deepEqual(errors,[]);
const inventoryPath = resolve(root,"docs/架构/目录清单.json");
const inventory = directoryInventory();
if (process.argv.includes("--write-index")) {
  writeFileSync(inventoryPath,JSON.stringify(inventory,null,2)+"\n");
} else {
  assert.ok(existsSync(inventoryPath),"目录清单缺失，请运行 npm run docs:inventory");
  assert.deepEqual(JSON.parse(readFileSync(inventoryPath,"utf8")),inventory,
    "目录清单与受维护文件不一致，请运行 npm run docs:inventory 并提交更新");
}
console.log(`目录分类检查通过：${Object.keys(layout.roots).length} 类根目录，${layout.scriptGroups.length} 类脚本，${layout.testGroups.length} 类测试。`);
