import bcrypt from "bcryptjs";
export const legacyFixtureNames=["剑仙小李","打野王者","中路法王","射手大神","辅助之光","边路战神","野区之王","中单教父","百里穿杨","游走大师"];
export async function fixtureSource(user,password="12345678901") {
  if (user.role!=="user" || user.deletedAt || user.isTemporary) return null;
  if (/^ci_[a-f0-9]{12}_/.test(user.username) && user.passwordHash==="integration-test") return "integration";
  if (/^ci_e2e_[a-f0-9]{12}$/.test(user.username) && await bcrypt.compare("Ci-browser-2026!",user.passwordHash)) return "browser";
  const name=user.username.replace(/^demo_test_/,"");
  if (!legacyFixtureNames.includes(name) || user.securityQuestion!=="你的出生城市是？") return null;
  if (!user.securityAnswerHash || !await bcrypt.compare(password,user.passwordHash) || !await bcrypt.compare("北京",user.securityAnswerHash)) return null;
  return user.username.startsWith("demo_test_") ? "marked-demo" : "legacy-demo";
}
export function knownFixtureRoom(name) {
  return name==="周五内战测试" || /^ci_[a-f0-9]{12}_(?:capacity|split)$/.test(name);
}
// Rooms and posts form a connected graph through their participants. A retained
// participant, an unmarked room, or an ordinary interaction protects the whole
// connected fixture component. Standalone posts need a proven fixture author.
export function exclusiveFixtureGraph(users, rooms, posts = []) {
  let ids = new Set(users.filter(user => !user.hasActiveUpload).map(user => user.id));
  let acceptedRooms = [], acceptedPosts = [];
  for (;;) {
    acceptedRooms = rooms.filter(room => knownFixtureRoom(room.name) && !room.hasUnverifiedParticipant
      && room.participants.length > 0 && room.participants.every(id => ids.has(id)));
    const roomIds = new Set(acceptedRooms.map(room => room.id));
    acceptedPosts = posts.filter(post => ids.has(post.authorId)
      && post.participants.every(id => ids.has(id))
      && post.tournamentIds.every(id => roomIds.has(id)));
    const postIds = new Set(acceptedPosts.map(post => post.id));
    const blocked = new Set([
      ...rooms.filter(room => !roomIds.has(room.id)).flatMap(room => room.participants),
      ...posts.filter(post => !postIds.has(post.id)).flatMap(post => post.participants),
    ].filter(id => ids.has(id)));
    if (!blocked.size) break;
    ids = new Set([...ids].filter(id => !blocked.has(id)));
  }
  return {
    userIds: [...ids].sort((a, b) => a - b),
    tournamentIds: acceptedRooms.map(room => room.id).sort((a, b) => a - b),
    postIds: acceptedPosts.map(post => post.id).sort((a, b) => a - b),
    protectedUserIds: users.filter(user => !ids.has(user.id)).map(user => user.id).sort((a, b) => a - b),
  };
}
export function exclusiveFixtures(users, rooms) {
  const { postIds: _postIds, ...scope } = exclusiveFixtureGraph(users, rooms);
  return scope;
}
