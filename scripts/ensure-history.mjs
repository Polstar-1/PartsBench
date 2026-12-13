// Cloudflare's build only downloads the newest commit, but the Updates list is built from recent commits
// (see updates-from-git.mjs). Ask git for the rest first. Does nothing, and never fails, when the history
// is already complete (like on your own computer) or when there is no git at all.
import { execFileSync } from "node:child_process";

try {
  const shallow = execFileSync("git", ["rev-parse", "--is-shallow-repository"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (shallow === "true") {
    execFileSync("git", ["fetch", "--unshallow", "--quiet"], { stdio: "ignore" });
    console.log("git history: downloaded the full history for the Updates list");
  }
} catch {
  console.log("git history: couldn't download more, the Updates list may be short");
}
