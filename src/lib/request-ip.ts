import { BlockList, isIP } from "node:net";
import { createHmac, timingSafeEqual } from "node:crypto";

export function normalizeRequestIp(value: string | null | undefined): string {
  const candidate = value?.trim().toLowerCase();
  if (!candidate || candidate.length > 64 || candidate.includes(",")) return "unknown";
  if (candidate.startsWith("::ffff:") && isIP(candidate.slice(7)) === 4) return candidate.slice(7);
  if (!isIP(candidate)) return "unknown";
  return isIP(candidate) === 6 ? new URL("http://[" + candidate + "]").hostname.slice(1, -1) : candidate;
}

export function trustedProxyList(value = ""): BlockList {
  const list = new BlockList();
  for (const entry of value.split(",").map(item => item.trim()).filter(Boolean)) {
    const [address, prefix, extra] = entry.split("/");
    const family = isIP(address);
    if (!family || extra !== undefined || (prefix !== undefined && (!/^\d+$/.test(prefix)
      || Number(prefix) < 1 || Number(prefix) > (family === 4 ? 32 : 128)))) {
      throw new Error("TRUSTED_PROXY_CIDRS must contain comma-separated IP addresses or nonzero CIDRs");
    }
    if (prefix === undefined) list.addAddress(address, family === 4 ? "ipv4" : "ipv6");
    else list.addSubnet(address, Number(prefix), family === 4 ? "ipv4" : "ipv6");
  }
  return list;
}

export function socketRequestIp(remote: string | undefined, forwarded: string | string[] | undefined, trusted: BlockList): string {
  const peer = normalizeRequestIp(remote);
  if (peer === "unknown") throw new Error("HTTP socket has no usable remote address");
  if (!trusted.check(peer, isIP(peer) === 4 ? "ipv4" : "ipv6")) return peer;
  if (forwarded === undefined) return peer; // Local health checks do not carry a proxy header.
  const client = normalizeRequestIp(typeof forwarded === "string" ? forwarded : null);
  if (client === "unknown") throw new Error("Trusted proxy must overwrite X-Real-IP with one client IP");
  return client;
}

export function ipProof(ip: string, secret: string): string {
  return createHmac("sha256", secret).update(ip).digest("hex");
}

export function verifiedRequestIp(headers: Headers): string | null {
  const secret = process.env.WZYWT_IP_HEADER_SECRET;
  const ip = normalizeRequestIp(headers.get("x-wzywt-client-ip"));
  const proof = headers.get("x-wzywt-ip-proof") || "";
  if (!secret || ip === "unknown" || !/^[a-f0-9]{64}$/.test(proof)) return null;
  const expected = ipProof(ip, secret);
  return timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(expected, "hex")) ? ip : null;
}

export function assertProxyConfiguration(environment: { NODE_ENV?: string; DEPLOY_ENVIRONMENT?: string; TRUSTED_PROXY_CIDRS?: string }) {
  const value = environment.TRUSTED_PROXY_CIDRS || "";
  trustedProxyList(value);
  if (environment.NODE_ENV !== "development" && (environment.DEPLOY_ENVIRONMENT || "production") === "production" && !value.trim()) {
    throw new Error("Public HTTPS ingress requires TRUSTED_PROXY_CIDRS for the exact proxy peer IP; direct LAN HTTP uses DEPLOY_ENVIRONMENT=local");
  }
}
