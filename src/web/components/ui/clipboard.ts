import { formatRoomInvite } from "@/features/tournaments/model";

const localHostnames = new Set(["localhost", "0.0.0.0", "[::1]", "[::]"]);

export function copyRoomInvite(room: { id: number; name: string; code: string }): Promise<void> {
  const url = new URL(`/tournaments/${room.id}`, window.location.origin);
  // A teammate opening a loopback URL would reach their own device.
  const host = url.hostname.replace(/\.$/, "");
  const localOnly = localHostnames.has(host) || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host);
  return copyText(formatRoomInvite(room.name, room.code, localOnly ? undefined : url.href));
}

/** Clipboard API requires a secure context; LAN HTTP uses the selection fallback. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Permission or browser policy can deny the modern API even on HTTPS.
    }
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = document.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0;font-size:16px";
  document.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
  } finally {
    textarea.remove();
    previous?.focus({ preventScroll: true });
    if (selection && ranges.length) {
      selection.removeAllRanges();
      ranges.forEach(range => selection.addRange(range));
    }
  }
}
