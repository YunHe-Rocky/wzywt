import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync,mkdirSync,writeFileSync,existsSync,rmSync,symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve,join } from "node:path";
import bcrypt from "bcryptjs";
import { cleanWorkspace,cleanupPlan } from "../../scripts/maintenance/clean-workspace.mjs";
import { fixtureSource,exclusiveFixtures } from "../../scripts/database/cleanup-policy.mjs";
import { assertIsolatedTestDatabase } from "../../scripts/database/fixture-policy.ts";

function fixture() {
  const directory=mkdtempSync(join(tmpdir(),"wzywt-cleanup-"));
  const file=(name,value="content")=>{const path=resolve(directory,name);mkdirSync(resolve(path,".."),{recursive:true});writeFileSync(path,value);return path;};
  return {directory,file,close:()=>rmSync(directory,{recursive:true,force:true})};
}
test("workspace cleanup removes only disposable outputs and preserves business data, unknown backups, fixtures and delivery",()=>{
  const f=fixture();
  try {
    for (const name of [".next/cache/result",".cache/validation/output",".cache/wechat-build.log","tools/promotional-video/.deps/ffmpeg"]) f.file(name);
    const retained=[".cache/media/post-videos/record.mp4",".cache/avatars/1_2.png",".cache/customer-backup.zip",".cache/private-log.log","data/announcements/正式公告.md",
      "prisma/migrations/existing/migration.sql","tests/fixtures/ocr/images/数据.jpg","tools/promotional-video/yanwu-arena-promo-1080p.mp4","node_modules/package/index.js"];
    retained.forEach(name=>f.file(name));
    const preview=cleanWorkspace({workspace:f.directory});
    assert.equal(preview.files,4);
    assert.ok(existsSync(resolve(f.directory,".next/cache/result")),"preview must not delete");
    const result=cleanWorkspace({workspace:f.directory,apply:true});
    assert.equal(result.files,4);
    for (const name of retained) assert.ok(existsSync(resolve(f.directory,name)),name);
    assert.equal(cleanupPlan(f.directory).length,0,"cleaning twice must be idempotent");
  } finally {f.close();}
});
test("cleanup rejects junctions before removing anything",()=>{
  const f=fixture(),outside=fixture();
  try {
    outside.file("keep");f.file(".next/output");mkdirSync(resolve(f.directory,".cache"),{recursive:true});
    symlinkSync(outside.directory,resolve(f.directory,".cache/validation"),process.platform==="win32"?"junction":"dir");
    assert.throws(()=>cleanWorkspace({workspace:f.directory,apply:true}),/链接/);
    assert.ok(existsSync(resolve(f.directory,".next/output")),"the whole plan must be validated first");
    assert.ok(existsSync(resolve(outside.directory,"keep")));
  } finally {f.close();outside.close();}
});
test("demo identification requires provenance and protects admins, ordinary names and changed passwords",async()=>{
  const base={id:1,username:"剑仙小李",role:"user",deletedAt:null,isTemporary:false,securityQuestion:"你的出生城市是？",
    passwordHash:await bcrypt.hash("12345678901",4),securityAnswerHash:await bcrypt.hash("北京",4)};
  assert.equal(await fixtureSource(base),"legacy-demo");
  assert.equal(await fixtureSource({...base,username:"demo_test_剑仙小李"}),"marked-demo");
  assert.equal(await fixtureSource({...base,role:"admin"}),null);
  assert.equal(await fixtureSource({...base,username:"正式用户"}),null);
  assert.equal(await fixtureSource({...base,passwordHash:await bcrypt.hash("Changed-password-2026!",4)}),null);
  assert.equal(await fixtureSource({...base,securityAnswerHash:await bcrypt.hash("上海",4)}),null);
  assert.equal(await fixtureSource({...base,isTemporary:true}),null);
  assert.equal(await fixtureSource({...base,username:"ci_012345abcdef_0",passwordHash:"integration-test"}),"integration");
  assert.equal(await fixtureSource({...base,username:"ci_012345abcdef_0",passwordHash:base.passwordHash}),null);
});
test("mixed real rooms protect connected fixtures until no cascading deletion can reach a real participant",()=>{
  const users=[{id:1},{id:2},{id:3}];
  assert.deepEqual(exclusiveFixtures(users,[{id:11,name:"周五内战测试",participants:[1,2]}]),
    {userIds:[1,2,3],tournamentIds:[11],protectedUserIds:[]});
  assert.deepEqual(exclusiveFixtures(users,[
    {id:11,name:"周五内战测试",participants:[1,2]},
    {id:12,name:"正式房间",participants:[2,100]},
  ]),{userIds:[3],tournamentIds:[],protectedUserIds:[1,2]});
});
test("fixture generation never targets production, remote hosts or ordinary local databases",()=>{
  assertIsolatedTestDatabase({NODE_ENV:"development",DATABASE_URL:"mysql://test:test@127.0.0.1/game_test"});
  for (const environment of [
    {NODE_ENV:"production",DATABASE_URL:"mysql://test:test@127.0.0.1/game_test"},
    {DATABASE_URL:"mysql://test:test@db.example/game_test"},
    {DATABASE_URL:"mysql://test:test@127.0.0.1/game"},
    {},
  ]) assert.throws(()=>assertIsolatedTestDatabase(environment));
});
