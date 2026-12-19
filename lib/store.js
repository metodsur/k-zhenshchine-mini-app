// Storage client. On Timeweb the data lives in Valkey (Redis protocol, VALKEY_URL);
// the Upstash Redis REST settings (KV_REST_API_*) remain as the fallback.
// Every call is best-effort: when storage is not configured, reads return null
// and writes are skipped, so the app keeps working without it.

let valkey = null;
// VALKEY_HOST/PORT/USER/PASSWORD, or one VALKEY_URL (redis://user:password@host:port).
function valkeyConfigured() {
  return Boolean(process.env.VALKEY_HOST || process.env.VALKEY_URL);
}

function valkeyClient() {
  if (!valkeyConfigured()) return null;
  if (!valkey) {
    const Redis = require("ioredis");
    const options = { maxRetriesPerRequest: 2, enableReadyCheck: true };
    valkey = process.env.VALKEY_HOST
      ? new Redis({ ...options, host: process.env.VALKEY_HOST, port: Number(process.env.VALKEY_PORT || 6379), username: process.env.VALKEY_USER || "default", password: process.env.VALKEY_PASSWORD })
      : new Redis(process.env.VALKEY_URL, options);
    valkey.on("error", (error) => console.error("Valkey error", error.message));
  }
  return valkey;
}

function config() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

function isConfigured() {
  return Boolean(valkeyConfigured() || config());
}

async function command(...args) {
  const cfg = config();
  if (cfg) {
    const response = await fetch(cfg.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args.map(String))
    });
    const data = await response.json();
    if (!response.ok || data.error) throw new Error("Storage command failed");
    return data.result;
  }
  const client = valkeyClient();
  if (client) {
    const [name, ...rest] = args.map(String);
    try {
      return await client.call(name, ...rest);
    } catch (error) {
      console.error("Valkey command failed", name, error.message);
      throw new Error("Storage command failed");
    }
  }
  return null;
}

const userKey = (userId) => `user:${userId}`;

// Keeps the first known date: re-joining the channel does not reset it.
async function rememberChannelJoin(userId, isoDate) {
  return command("HSETNX", userKey(userId), "channel_joined_at", isoDate);
}

async function getChannelJoin(userId) {
  return command("HGET", userKey(userId), "channel_joined_at");
}

// Returns true only the first time a key is claimed (used to send a reminder once).
async function claimOnce(key, ttlSeconds) {
  if (!isConfigured()) return true;
  return (await command("SET", key, "1", "NX", "EX", ttlSeconds)) === "OK";
}

// Start-flow progress of a channel member:
//  rituals_seen_at — reached the ritual page (end of the start pages);
//  ritual_done_at  — pressed "Пройти ритуал в Telegram": from then on the app opens straight to "Пространство".
// (onboarded_at is the earlier name of ritual_done_at and still counts.)
async function markRitualsSeen(userId) {
  return command("HSETNX", userKey(userId), "rituals_seen_at", new Date().toISOString());
}

async function markRitualDone(userId) {
  return command("HSETNX", userKey(userId), "ritual_done_at", new Date().toISOString());
}

async function onboardingState(userId) {
  const [seen, done, legacy] = (await command("HMGET", userKey(userId), "rituals_seen_at", "ritual_done_at", "onboarded_at")) || [];
  return { rituals_seen: Boolean(seen || done || legacy), ritual_done: Boolean(done || legacy) };
}

module.exports = { isConfigured, command, rememberChannelJoin, getChannelJoin, claimOnce, markRitualsSeen, markRitualDone, onboardingState };
