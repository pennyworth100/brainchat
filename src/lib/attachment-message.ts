/** Attachment descriptions travel in a bounded header; multipart stays file-only. */
export interface AttachmentMessage { caption: string; recipient: string }
export function normalizeAttachmentMessage(value: unknown): AttachmentMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid attachment description");
  const { caption = "", recipient = "" } = value as Record<string, unknown>;
  if (typeof caption !== "string" || typeof recipient !== "string" ||
      caption.length > 1000 || recipient.length > 64 || /[\r\n\x00-\x1f]/.test(recipient)) {
    throw new Error("Invalid attachment description (caption max 1000, recipient max 64)");
  }
  return { caption: caption.trim(), recipient: recipient.trim() };
}
export function encodeAttachmentMessage(value: AttachmentMessage): string {
  return encodeURIComponent(JSON.stringify(normalizeAttachmentMessage(value)));
}
export function decodeAttachmentMessage(value: unknown): AttachmentMessage {
  if (value === undefined) return { caption: "", recipient: "" };
  if (typeof value !== "string" || value.length > 13000) throw new Error("Invalid attachment description");
  try { return normalizeAttachmentMessage(JSON.parse(decodeURIComponent(value))); }
  catch { throw new Error("Invalid attachment description"); }
}
export function addressedMessage(caption: string, recipient: string): string {
  return [recipient.trim() ? `@${recipient.trim()}` : "", caption.trim()].filter(Boolean).join(" ");
}
