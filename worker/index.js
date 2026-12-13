/* global caches */
// Cloudflare Worker: serves the built app (dist/) for free and runs the same server functions that used to live on
// Vercel. Each api/*.js file keeps its Vercel-style (req, res) shape; adapt() below makes a Worker request look like
// one, so none of that code had to be rewritten.
import ask from "../api/ask.js";
import billing from "../api/billing.js";
import deleteAccount from "../api/delete-account.js";
import parts from "../api/parts.js";
import reminders, { runReminders } from "../api/reminders.js";
import seo from "../api/seo.js";
import stripeWebhook from "../api/stripe-webhook.js";

const API = {
  ask,
  billing,
  "delete-account": deleteAccount,
  parts,
  reminders,
  seo,
  "stripe-webhook": stripeWebhook,
};
const RAW_BODY = new Set(["stripe-webhook"]); // Stripe's signature check needs the exact bytes, so don't parse these

// Make the secrets/settings from the Cloudflare dashboard visible as process.env, which the handlers read.
function loadEnv(env) {
  for (const [k, v] of Object.entries(env || {})) if (typeof v === "string") process.env[k] = v;
}

// Wrap a Worker Request as a Vercel-style (req, res) pair, run the handler, and turn what it wrote into a Response.
async function adapt(handler, request, query, raw) {
  const url = new URL(request.url);
  const headers = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });

  let bytes = new Uint8Array(0);
  if (request.method !== "GET" && request.method !== "HEAD") bytes = new Uint8Array(await request.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let body = text;
  if (!raw && /json/i.test(headers["content-type"] || "")) { try { body = JSON.parse(text); } catch { body = {}; } }

  const req = {
    method: request.method,
    url: url.pathname + url.search,
    headers,
    query,
    body,
    async *[Symbol.asyncIterator]() { if (bytes.length) yield bytes; },
  };

  const out = new Headers();
  let status = 200;
  let payload = null;
  let done = false;
  const res = {
    get statusCode() { return status; },
    set statusCode(n) { status = n; },
    setHeader(k, v) { out.set(k, String(v)); return res; },
    getHeader(k) { return out.get(k) || undefined; },
    status(n) { status = n; return res; },
    json(o) { if (!out.has("content-type")) out.set("content-type", "application/json; charset=utf-8"); payload = JSON.stringify(o); done = true; return res; },
    send(d) {
      if (d !== null && typeof d === "object" && !(d instanceof Uint8Array)) return res.json(d);
      payload = d == null ? "" : d; done = true; return res;
    },
    end(d) { if (d != null) payload = d; done = true; return res; },
  };
  await handler(req, res);
  if (!done) payload = "";
  const noBody = status === 204 || status === 304 || request.method === "HEAD";
  return new Response(noBody ? null : payload, { status, headers: out });
}

// /parts, /parts/2015-nissan-rogue, /parts/2015-nissan-rogue/front-brake-pads  ->  the seo page handler
function seoQuery(pathname) {
  const seg = pathname.replace(/\/+$/, "").split("/").filter(Boolean).slice(1).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const q = {};
  if (seg[0]) q.vehicle = seg[0];
  if (seg[1]) q.part = seg[1];
  return q;
}

async function cached(request, ctx, produce) {
  const cache = caches.default;
  const key = new Request(request.url, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await produce();
  if (res.status === 200 && /s-maxage/.test(res.headers.get("cache-control") || "")) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    loadEnv(env);
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // TEMPORARY: lists the NAMES (never the values) of the settings this Worker can see. Remove once keys work.
      if (path === "/api/envcheck") {
        const names = Object.keys(env || {}).filter((k) => k !== "ASSETS").sort();
        return new Response(JSON.stringify({ seenByWorker: names, seenInProcessEnv: names.filter((k) => typeof process.env[k] === "string") }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
      }
      if (path === "/parts" || path.startsWith("/parts/")) {
        if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
        if (path.split("/").filter(Boolean).length > 3) return env.ASSETS.fetch(request);
        return await cached(request, ctx, () => adapt(seo, request, seoQuery(path), false));
      }
      if (path.startsWith("/api/")) {
        const name = path.slice(5).replace(/\/+$/, "");
        const handler = Object.prototype.hasOwnProperty.call(API, name) ? API[name] : null;
        if (!handler) return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: { "content-type": "application/json" } });
        const query = Object.fromEntries(url.searchParams);
        // eBay search results carry their own short Cache-Control; cache them like the pages
        if (name === "parts" && request.method === "GET") return await cached(request, ctx, () => adapt(handler, request, query, false));
        return await adapt(handler, request, query, RAW_BODY.has(name));
      }
    } catch {
      return new Response("Something went wrong. Please try again.", { status: 500, headers: { "cache-control": "no-store" } });
    }
    return env.ASSETS.fetch(request); // everything else is a file from dist/ (or the app's index.html)
  },

  // Cloudflare's timer (see wrangler.jsonc) replaces Vercel's daily cron: emails everyone with a reminder due.
  async scheduled(_event, env, ctx) {
    loadEnv(env);
    if (!(env.SUPABASE_SERVICE_ROLE_KEY && env.RESEND_API_KEY && env.CRON_SECRET)) return;
    ctx.waitUntil(runReminders(process.env, fetch).then((s) => console.log("reminders", JSON.stringify(s))).catch((e) => console.log("reminders failed", String(e && e.message || e))));
  },
};
