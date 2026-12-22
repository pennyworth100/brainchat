import test from "node:test";
import assert from "node:assert/strict";
import { addressedMessage, encodeAttachmentMessage, decodeAttachmentMessage } from "./attachment-message";
import { uploadRoomFile } from "./upload-client";

test("attachment metadata survives unicode and produces one addressed caption", () => {
  const value = { caption: "Spójrz na zdjęcie 🦇\nDruga linia", recipient: "Elon" };
  assert.deepEqual(decodeAttachmentMessage(encodeAttachmentMessage(value)), value);
  assert.equal(addressedMessage(value.caption, value.recipient), "@Elon Spójrz na zdjęcie 🦇\nDruga linia");
  assert.deepEqual(decodeAttachmentMessage(undefined), { caption: "", recipient: "" });
  assert.equal(addressedMessage(" hello ", ""), "hello");
});
test("invalid or oversized metadata is rejected, never truncated", () => {
  for (const value of ["%zz", "%7B", ["x"], "x".repeat(13001), encodeURIComponent("null"), encodeURIComponent("[]"),
    encodeURIComponent(JSON.stringify({ caption: 2 })), encodeURIComponent(JSON.stringify({ recipient: "A\nB" })),
    encodeURIComponent(JSON.stringify({ caption: "x".repeat(1001) }))]) {
    assert.throws(() => decodeAttachmentMessage(value));
  }
});
test("file caption and recipient share one request and one returned message, with file-only multipart", async () => {
  let calls = 0;
  const message = { id: 123, username: "Max", type: "file" as const, ts: 1, message: "@Elon opis", name: "test.txt" };
  const result = await uploadRoomFile(new File(["sample"], "test.txt"), "qa",
    { sync: async () => "socket", reconnect: async () => assert.fail() }, async (_url, options) => {
      calls++;
      assert.deepEqual(decodeAttachmentMessage((options!.headers as Record<string,string>)["x-dimle-message"]), { caption: "opis", recipient: "Elon" });
      assert.deepEqual([...((options!.body as FormData).keys())], ["file"]);
      return Response.json({ message });
    }, { caption: "opis", recipient: "Elon" });
  assert.equal(calls, 1);
  assert.deepEqual(result.message, message);
});
test("invalid caption prevents upload and ambiguous failure is never retried", async () => {
  const session = { sync: async () => "socket", reconnect: async () => assert.fail() };
  const file = new File(["sample"], "test.txt");
  await assert.rejects(uploadRoomFile(file, "qa", session, async () => assert.fail(), { caption: "x".repeat(1001), recipient: "" }));
  let calls = 0;
  await assert.rejects(uploadRoomFile(file, "qa", session, async () => { calls++; throw new TypeError("lost"); }, { caption: "opis", recipient: "Elon" }), /Check the chat/);
  assert.equal(calls, 1);
});
