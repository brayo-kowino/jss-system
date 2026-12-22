// Run after npm run build. Uses a disposable, signed-out Chromium profile.
// No user browser session or school credentials are involved.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const sw = await readFile("dist/sw.js", "utf8");
const loginAssets = JSON.parse(sw.match(/const BUILD_ASSETS = (.*);/)[1]);
const workspaceAssets = JSON.parse(sw.match(/const WORKSPACE_ASSETS = (.*);/)[1]);
const settingsChunk = /^\/assets\/settings\.service-[\w-]+\.js$/;
assert.ok(loginAssets.every(path => !settingsChunk.test(path)), "Login precaches the school settings bundle");
assert.ok(workspaceAssets.some(path => settingsChunk.test(path)), "Missing offline school settings bundle");
const pages = workspaceAssets.filter(path => /^\/assets\/(marks|attendance|dashboard|timetable|sync-review)-[\w-]{8}\.js$/.test(path));
assert.equal(pages.length, 5, "Missing deferred offline route bundles");
const cachedWorkspace = `Promise.all(${JSON.stringify(workspaceAssets)}.map(async url => !!await caches.match(url)))`;

const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  let path = new URL(req.url, "http://localhost").pathname;
  if (path === "/app/") path += "index.html";
  if (path === "/status") path = "/status.html";
  if (!/^\/[\w./-]+$/.test(path) || path.includes("..")) return res.writeHead(400).end();
  try {
    const data = await readFile("dist" + path);
    res.writeHead(200, { "Content-Type": types[extname(path)] || "application/octet-stream", "Cache-Control": "no-store" }).end(data);
  } catch { res.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port;
const profile = await mkdtemp(join(tmpdir(), "eeskia-boot-"));
const chrome = spawn(process.env.CHROME_BIN || (process.platform === "win32" ?
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" : "google-chrome"), [
  "--headless", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
  "--user-data-dir=" + profile, "--remote-debugging-pipe", "about:blank",
], { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
const pending = new Map();
let next = 0, buffer = "";
chrome.stdio[4].setEncoding("utf8").on("data", data => {
  const messages = (buffer + data).split("\0");
  buffer = messages.pop();
  for (const message of messages) {
    const event = JSON.parse(message);
    if (event.method === "Runtime.exceptionThrown") console.warn(event.params.exceptionDetails.text);
    if (event.method === "Network.loadingFailed" && event.params.type === "Script") console.warn(event.params.errorText);
    pending.get(event.id)?.(event);
  }
});
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error("Browser did not answer " + method)), 12000);
    pending.set(id, event => {
      clearTimeout(timer);
      pending.delete(id);
      if (event.error) reject(new Error(event.error.message));
      else resolve(event.result);
    });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}
async function page(offline, { warmWorkspace = false, expectWorkspace = false } = {}) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  await call("Runtime.enable");
  await call("Network.enable");
  await call("Network.setCacheDisabled", { cacheDisabled: true });
  if (offline) await call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await call("Page.navigate", { url: base + "/app/?boot=" + Date.now() + "#/login" });
  let state;
  for (let i = 0; i < 90; i++) {
    await sleep(500);
    const output = await call("Runtime.evaluate", { expression: `(async () => ({
      controlled: !!navigator.serviceWorker?.controller,
      online: navigator.onLine,
      login: !!document.getElementById("login-form"),
      offlineControls: !!document.querySelector("#trust-offline, #login-offline-banner"),
      shell: location.pathname === "/app/",
      icons: !!document.fonts?.check('24px "Material Symbols Rounded"'),
      cached: (await globalThis.caches?.keys())?.length,
    }))()`, awaitPromise: true, returnByValue: true });
    state = output.result.value;
    if (state?.controlled && state.login) break;
  }
  console.log(state);
  assert.ok(state?.shell && state.controlled && state.login && state.icons);
  assert.equal(state.online, !offline);
  assert.equal(state.offlineControls, false);
  async function workspaceStatus() {
    const { result } = await call("Runtime.evaluate", { expression: cachedWorkspace, awaitPromise: true, returnByValue: true });
    return result.value;
  }
  if (!expectWorkspace) assert.ok((await workspaceStatus()).every(cached => !cached), "Login cached deferred workspace files");
  if (warmWorkspace) {
    // Exercise the worker message sent after workspace verification without logging into a school.
    await call("Runtime.evaluate", { expression: 'navigator.serviceWorker.controller.postMessage({ type: "PRECACHE_WORKSPACE" })' });
    let status;
    for (let i = 0; i < 30; i++) {
      status = await workspaceStatus();
      if (status.every(Boolean)) break;
      await sleep(500);
    }
    assert.ok(status.every(Boolean), "Workspace warmup did not cache every asset");
  }
  if (offline && expectWorkspace) {
    const imports = await call("Runtime.evaluate", {
      expression: "Promise.all(" + JSON.stringify(pages) + ".map(url => import(url).then(() => true)))",
      awaitPromise: true, returnByValue: true,
    });
    if (imports.exceptionDetails) throw new Error(imports.exceptionDetails.exception?.description);
    assert.ok(imports.result.value.every(Boolean));
    console.log("Loaded all five offline route modules and their static imports.");
  }
  await send("Target.closeTarget", { targetId });
}
try {
  await page(false);
  await page(true);
  await page(false, { warmWorkspace: true });
  await page(true, { expectWorkspace: true });
} finally {
  server.close();
  const exit = once(chrome, "exit");
  await send("Browser.close").catch(() => chrome.kill());
  await Promise.race([exit, sleep(1500)]);
  assert.ok(profile.startsWith(join(tmpdir(), "eeskia-boot-")));
  await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
