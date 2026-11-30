import { existsSync, lstatSync, realpathSync, readdirSync, rmSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { root, layout } from "../quality/repository-layout.mjs";
export function cleanupPlan(workspace=root) {
  const canonical=realpathSync(workspace);
  const candidates=[...layout.disposablePaths];
  // Only named diagnostic outputs under .cache are disposable. Media and avatars
  // can be the configured business storage and are never traversed here.
  const cache=resolve(canonical,".cache");
  if (existsSync(cache) && !lstatSync(cache).isSymbolicLink()) {
    for (const entry of readdirSync(cache,{withFileTypes:true})) {
      if (entry.isFile() && (/^(?:resource-governor-(?:build|check|entry|http|lint|unit)|wechat-build|repository-(?:check|lint|build|deploy|python-install))\.log$/.test(entry.name) || /^wechat-(?:plan-before\.md|public-(?:login|mobile)\.png)$/.test(entry.name) || /^(?:导读重写前备份|微信入口脚本修改前|微信访问文档修改前)-\d{8}T\d{6}Z\.zip$/.test(entry.name))) candidates.push(".cache/"+entry.name);
    }
  }
  const result=[];
  for (const name of candidates) {
    const path=resolve(canonical,name), inside=relative(canonical,path);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw new Error("清理目标越出项目："+name);
    if (!existsSync(path)) continue;
    if (lstatSync(path).isSymbolicLink() || realpathSync(path)!==path) throw new Error("拒绝通过链接清理："+name);
    function inspect(file) {
      const stat=lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error("清理目标中包含链接："+name);
      if (!stat.isDirectory()) return {files:1,bytes:stat.size};
      const totals={files:0,bytes:0};
      for (const entry of readdirSync(file)) {
        const item=inspect(resolve(file,entry)); totals.files+=item.files; totals.bytes+=item.bytes;
      }
      return totals;
    }
    result.push({path:name,...inspect(path)});
  }
  return result;
}
export function cleanWorkspace({workspace=root,apply=false}={}) {
  const plan=cleanupPlan(workspace);
  if (apply) for (const item of plan) rmSync(resolve(workspace,item.path),{recursive:true,force:false});
  return {mode:apply?"已清理":"预览",files:plan.reduce((n,item)=>n+item.files,0),bytes:plan.reduce((n,item)=>n+item.bytes,0),items:plan};
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if (args.some(arg=>!["--dry-run","--apply"].includes(arg)) || (args.includes("--dry-run")&&args.includes("--apply"))) throw new Error("用法：npm run clean:workspace -- [--dry-run|--apply]");
  console.log(JSON.stringify(cleanWorkspace({apply:args.includes("--apply")}),null,2));
}
