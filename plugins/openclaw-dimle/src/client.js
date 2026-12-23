const MAX_MESSAGE_LENGTH = 10_000;

function normalizeBaseUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error("Dimle baseUrl must use HTTPS");
  }
  return url.toString().replace(/\/$/, "");
}

async function requestJson(url, options, timeoutMs = 10_000) {
  const signal = AbortSignal.timeout(timeoutMs);
  const response = await fetch(url, { ...options, signal });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body?.error || `Dimle HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

export function createDimleClient({ baseUrl, apiKey, username, legacyApi = false, timeoutMs = 10_000 }) {
  const root = normalizeBaseUrl(baseUrl);
  const headers = { "x-api-key": apiKey };
  function subscriptionUrl(subscriptionId) {
    if (legacyApi) throw new Error("Subscription discovery is unavailable with legacyApi");
    if (typeof subscriptionId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(subscriptionId)) {
      throw new Error("Invalid Dimle subscription ID");
    }
    return `${root}/api/agent/subscriptions/${encodeURIComponent(subscriptionId)}`;
  }


  return {

    async activateSubscription(subscriptionId) {
      const body = await requestJson(`${subscriptionUrl(subscriptionId)}/activate`,
        { method: "POST", headers, redirect: "error" }, timeoutMs);
      if (!body || typeof body.created !== "boolean") throw new Error("Invalid subscription activation response");
      return { created: body.created };
    },

    async getSubscriptionRooms(subscriptionId, { after = "", limit = 100 } = {}) {
      const url = subscriptionUrl(subscriptionId);
      if (typeof after !== "string" || (after !== "" && !/^[A-Za-z0-9_-]{4,64}$/.test(after)) ||
          !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid subscription room page request");
      const query = new URLSearchParams({ after, limit: String(limit) });
      const body = await requestJson(`${url}/rooms?${query}`, { headers, redirect: "error" }, timeoutMs);
      if (!body || !Array.isArray(body.rooms) || body.rooms.length > limit ||
          !(body.nextCursor === null || (typeof body.nextCursor === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(body.nextCursor))) ||
          body.rooms.some(room => !room || typeof room.roomId !== "string" || !/^[A-Za-z0-9_-]{4,64}$/.test(room.roomId) ||
            !Number.isSafeInteger(room.initialCursor) || room.initialCursor < 0)) {
        throw new Error("Invalid subscription room page response");
      }
      return { rooms: body.rooms, nextCursor: body.nextCursor };
    },

    async getMessages(roomId, afterId = 0) {
      const query = new URLSearchParams({ afterId: String(afterId) });
      const body = await requestJson(
        `${root}/api/messages/${encodeURIComponent(roomId)}${legacyApi ? '' : '?' + query}`,
        { headers },
        timeoutMs
      );
      return Array.isArray(body.messages) ? body.messages : [];
    },

    async sendMessage({ roomId, text, clientMessageId }) {
      if (typeof text !== "string" || text.length < 1 || text.length > MAX_MESSAGE_LENGTH) {
        throw new Error("Dimle message must contain 1-10000 characters");
      }
      return requestJson(
        `${root}/api/send`,
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ roomId, message: text, clientMessageId, ...(legacyApi ? { username } : {}) }),
          redirect: 'error',
        },
        timeoutMs
      );
    },
  };
}

export function parseDimleTarget(target) {
  // Random room IDs are case-sensitive. Only readable aliases are canonicalized,
  // matching the server normalizeRoomId contract; never rewrite discovered IDs.
  const raw = String(target).replace(/^room:/, "").trim();
  const roomId = /^[a-z]{3,5}\d{3}$/i.test(raw) ? raw.toLowerCase() : raw;
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(roomId)) throw new Error("Invalid Dimle room target");
  return roomId;
}
