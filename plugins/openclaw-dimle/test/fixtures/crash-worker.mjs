import { CursorStore } from "../../src/cursor-store.js";
import { pollRoomOnce } from "../../src/monitor.js";

const [file, mode] = process.argv.slice(2);
const dispatched = [];
const options = {
  roomId: "fixture-crash", ownUsername: "Alfred",
  cursorStore: new CursorStore(file),
  client: { getMessages: async () => [11, 12, 13].map(id => ({
    id, username: "Max", message: "synthetic restart event",
  })) },
  dispatch: async event => {
    if (mode === "pause" && event.id === 12) {
      process.send({ paused: event.id, dispatched });
      // Hold before any effect for event 12; this is not an exactly-once test.
      await new Promise(() => { setInterval(() => {}, 1000); });
    }
    dispatched.push(event.id);
  },
};
const first = await pollRoomOnce(options);
const second = await pollRoomOnce(options);
process.send({ dispatched, first, second }, () => process.disconnect());
