/* Autodex scanner endpoint (Vercel serverless function).
   The model key is read from the ANTHROPIC_API_KEY environment variable and never leaves the server.
   The prompts and output schemas are fixed here, so this endpoint only identifies cars: it is not a general relay. */
import Anthropic from "@anthropic-ai/sdk";
import "../scanner.js";
import "../catalog.js";

const { CAR_SCHEMA, INTERIOR_SCHEMA, carPrompt, interiorPrompt } = globalThis.AUTODEX_SCAN;
const MAKES = Object.keys(globalThis.AUTODEX_CATALOG || {});
const MODEL = process.env.AUTODEX_MODEL || "claude-haiku-5-5";
const MAX_IMAGE_CHARS = 3_000_000; // base64 of a ~2.2 MB JPEG; the page sends ~1568px images well under this
const PER_IP = { limit: +process.env.AUTODEX_PER_IP || 20, windowMs: 10 * 60 * 1000 };
const PER_INSTANCE_HOURLY = +process.env.AUTODEX_HOURLY || 400;

let client = null;
const hits = new Map(); // ip -> [timestamps]; best effort, per warm instance
let hourStart = Date.now(), hourCount = 0;

function limited(ip) {
  const now = Date.now();
  if (now - hourStart > 3600_000) { hourStart = now; hourCount = 0; }
  if (hourCount >= PER_INSTANCE_HOURLY) return true;
  const list = (hits.get(ip) || []).filter((t) => now - t < PER_IP.windowMs);
  if (list.length >= PER_IP.limit) { hits.set(ip, list); return true; }
  list.push(now); hits.set(ip, list); hourCount++;
  if (hits.size > 5000) hits.clear();
  return false;
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin GETs and non-browser clients send no Origin; the rate limit covers those
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function parseJSON(t) {
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  return null;
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body);
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > MAX_IMAGE_CHARS + 10_000) throw { status: 413 }; }
  return JSON.parse(raw || "{}");
}

export default async function handler(req, res) {
  if (req.method === "GET") return send(res, 200, { ok: true, ready: !!process.env.ANTHROPIC_API_KEY });
  if (req.method !== "POST") { res.setHeader("allow", "GET, POST"); return send(res, 405, { error: "method" }); }
  if (!sameOrigin(req)) return send(res, 403, { error: "forbidden" });
  if (!process.env.ANTHROPIC_API_KEY) return send(res, 503, { error: "not_configured" });

  const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "?").split(",")[0].trim();
  if (limited(ip)) return send(res, 429, { error: "rate_limited" });

  let body;
  try { body = await readBody(req); } catch (e) { return send(res, e && e.status === 413 ? 413 : 400, { error: e && e.status === 413 ? "too_large" : "bad_request" }); }
  const kind = body && body.kind;
  const image = body && body.image;
  if (kind !== "car" && kind !== "interior") return send(res, 400, { error: "bad_request" });
  if (typeof image !== "string" || !image.startsWith("/9j/")) return send(res, 400, { error: "image_rejected" });
  if (image.length > MAX_IMAGE_CHARS) return send(res, 413, { error: "too_large" });
  if (!/^[A-Za-z0-9+/]+=*$/.test(image)) return send(res, 400, { error: "image_rejected" });

  const prompt = kind === "car" ? carPrompt(MAKES) : interiorPrompt(typeof body.model === "string" ? body.model.replace(/[^\w .\-]/g, "") : "");
  const schema = kind === "car" ? CAR_SCHEMA : INTERIOR_SCHEMA;
  client ||= new Anthropic({ maxRetries: 1, timeout: 25_000 });
  const params = {
    model: MODEL, max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } },
      { type: "text", text: prompt },
    ] }],
  };

  try {
    let msg;
    try { msg = await client.messages.create(params); }
    catch (e) {
      if (e && e.status === 400 && /format|schema|output_config/i.test(String(e.message))) {
        params.output_config = { effort: "low" };
        params.messages[0].content[1].text += "\nReply with only the JSON object.";
        msg = await client.messages.create(params);
      } else throw e;
    }
    if (msg.stop_reason === "refusal") return send(res, 422, { error: "refused" });
    const result = parseJSON(msg.content.filter((b) => b.type === "text").map((b) => b.text).join(""));
    if (!result || msg.stop_reason === "max_tokens") return send(res, 502, { error: "invalid_json" });
    return send(res, 200, { result });
  } catch (e) {
    const st = e && e.status;
    console.error("scan failed", st || "", e && e.message);
    if (st === 400 && /image/i.test(String(e.message))) return send(res, 400, { error: "image_rejected" });
    if (st === 429) return send(res, 429, { error: "rate_limited" });
    if (st === 401 || st === 403) return send(res, 503, { error: "not_configured" });
    return send(res, 503, { error: "busy" });
  }
}
