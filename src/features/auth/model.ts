export const PRESET_QUESTIONS = [
  "你的出生城市是？",
  "你母亲的名字是？",
  "你父亲的名字是？",
  "你第一只宠物的名字是？",
  "你最喜欢的电影角色是？",
  "你的小学名称是？",
  "你最好的朋友的名字是？",
  "你的座右铭是？",
];

export const AUTH_USERNAME_MIN_LENGTH = 2;
export const AUTH_USERNAME_MAX_LENGTH = 32;
export const AUTH_PASSWORD_MIN_LENGTH = 11;
export const BCRYPT_MAX_PASSWORD_BYTES = 72;

export function normalizeAuthUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const username = value.trim();
  return username.length >= AUTH_USERNAME_MIN_LENGTH && username.length <= AUTH_USERNAME_MAX_LENGTH ? username : null;
}

export function passwordValidationError(value: unknown, minimumLength = AUTH_PASSWORD_MIN_LENGTH): string | null {
  if (typeof value !== "string" || value.length < minimumLength) return `密码至少${minimumLength}位`;
  if (new TextEncoder().encode(value).byteLength > BCRYPT_MAX_PASSWORD_BYTES) return "密码 UTF-8 编码后不能超过72字节";
  return null;
}

export function normalizeSecurityAnswer(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const answer = value.trim();
  return answer && new TextEncoder().encode(answer).byteLength <= BCRYPT_MAX_PASSWORD_BYTES ? answer : null;
}

export { resolveAuthState } from "@/core/auth-state";
export type { SessionIdentitySnapshot, PersistedIdentity, AuthState } from "@/core/auth-state";
