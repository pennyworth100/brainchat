/** One message may contain up to five files; accepted total is bounded. */
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export function validateAttachmentBatch(files: ReadonlyArray<{ size: number }>) {
  if (!files.length || files.length > MAX_ATTACHMENTS) throw new Error("Choose between 1 and 5 files.");
  if (files.some(file => !Number.isSafeInteger(file.size) || file.size < 0) ||
      files.reduce((sum, file) => sum + file.size, 0) > MAX_ATTACHMENT_BYTES) {
    throw new Error("Attachments are too large (maximum 100 MB in total).");
  }
}
export function appendAttachmentDraft<T extends { size: number }>(current: readonly T[], added: readonly T[]): T[] {
  const combined = [...current, ...added];
  validateAttachmentBatch(combined);
  return combined;
}
