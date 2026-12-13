// Writes dist/sitemap.xml while the site is being built, so Google's sitemap requests are plain files
// (free and unlimited on Cloudflare) instead of running code each time.
import { mkdirSync, writeFileSync } from "node:fs";
import handler from "../api/sitemap.js";

let xml = "";
handler({}, { setHeader() {}, status() { return this; }, send(s) { xml = s; return this; } });
if (!xml.includes("<urlset")) throw new Error("sitemap came out empty");
mkdirSync("dist", { recursive: true });
writeFileSync("dist/sitemap.xml", xml);
console.log("sitemap.xml:", (xml.match(/<url>/g) || []).length, "urls");
