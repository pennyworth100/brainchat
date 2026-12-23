import type { ChatMessage, RoomSession } from "./room-session";

import { encodeAttachmentMessage, type AttachmentMessage } from "./attachment-message";

import { validateAttachmentBatch } from "./attachment-batch";

export const MAX_FILE_SIZE = 100 * 1024 * 1024;

export async function uploadRoomFile(
  file: File,
  roomId: string,
  session: Pick<RoomSession, "sync" | "reconnect">,
  request: typeof fetch = fetch,
  description: AttachmentMessage = { caption: "", recipient: "" }
): Promise<{ message: ChatMessage }> {
  return uploadFiles([file], false, roomId, session, request, description);
}

export async function uploadRoomFiles(
  files: File[], roomId: string,
  session: Pick<RoomSession, "sync" | "reconnect">,
  request: typeof fetch = fetch,
  description: AttachmentMessage = { caption: "", recipient: "" }
): Promise<{ message: ChatMessage }> {
  return uploadFiles(files, true, roomId, session, request, description);
}

async function uploadFiles(
  files: File[], batch: boolean, roomId: string,
  session: Pick<RoomSession, "sync" | "reconnect">,
  request: typeof fetch, description: AttachmentMessage
): Promise<{ message: ChatMessage }> {
  validateAttachmentBatch(files);
  const metadata = encodeAttachmentMessage(description);
  let socketId = await session.sync();
  // Only retry a rejected authentication request: it cannot have saved a file.
  // Never retry ambiguous network failures, which might already be committed.
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const form = new FormData();
      for (const file of files) form.append(batch ? "files" : "file", file);
      const response = await request(batch ? "/api/uploads" : "/api/upload", {
        method: "POST",
        headers: { "x-room-id": roomId, "x-socket-id": socketId, "x-dimle-message": metadata },
        body: form,
        signal: controller.signal,
      });
      if (response.status === 401 && attempt === 0) {
        socketId = await session.reconnect();
        continue;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const fallback = response.status === 413 ? "File is too large (maximum 100 MB)."
          : response.status === 429 ? "Too many uploads. Please try again later."
          : `Upload rejected (HTTP ${response.status}).`;
        throw new Error(typeof data.error === "string" ? data.error : fallback);
      }
      return data;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error("Upload timed out. Check the chat before retrying.");
      }
      if (err instanceof TypeError) throw new Error("Network interrupted. Check the chat before retrying.");
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Please rejoin the room before uploading.");
}
