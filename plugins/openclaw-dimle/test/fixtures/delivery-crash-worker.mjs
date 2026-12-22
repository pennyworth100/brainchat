import fs from 'node:fs/promises';
import path from 'node:path';
import { CursorStore } from '../../src/cursor-store.js';
import { DeliveryStore } from '../../src/delivery-store.js';
import { pollRoomOnce } from '../../src/monitor.js';

const [file, mode] = process.argv.slice(2);
const root = path.dirname(file);
const store = new DeliveryStore(path.join(root, 'replies'));
const pause = async () => {
  process.send({ paused: mode });
  await new Promise(() => { setInterval(() => {}, 1000); });
};
try {
  const result = await pollRoomOnce({
    roomId: 'fixture-crash', ownUsername: 'Alfred', cursorStore: new CursorStore(file),
    client: { getMessages: async () => [{ id: 11, username: 'Max', message: 'synthetic' }] },
    dispatch: async event => {
      const reply = mode === 'changed' ? 'changed synthetic reply' : 'synthetic reply';
      await store.send(`reply-${event.roomId}-${event.id}-0`, reply, async () => {
        // Persistent local effect, not an HTTP request or proof of live delivery.
        const handle = await fs.open(path.join(root, 'effects.log'), 'a');
        try { await handle.writeFile(`${event.id}\n`); await handle.sync(); }
        finally { await handle.close(); }
        if (mode === 'sending') await pause();
        return { messageId: 'synthetic-11' };
      });
      if (mode === 'sent') await pause();
    },
  });
  process.send({ result }, () => process.disconnect());
} catch (error) {
  process.send({ error: error.message }, () => process.disconnect());
}
