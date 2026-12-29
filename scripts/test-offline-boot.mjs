// Run after npm run build. Uses a disposable, signed-out Chromium profile.
// No user browser session or school credentials are involved.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { once } from "node:events";
import { registerHooks } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const sw = await readFile("dist/sw.js", "utf8");
const loginAssets = JSON.parse(sw.match(/const BUILD_ASSETS = (.*);/)[1]);
const workspaceAssets = JSON.parse(sw.match(/const WORKSPACE_ASSETS = (.*);/)[1]);
const publicAssets = JSON.parse(await readFile("dist/workspace-asset-access.json", "utf8"));
const settingsChunk = /^\/assets\/build\/settings\.service-[\w-]+\.js$/;
assert.ok(loginAssets.every(path => !settingsChunk.test(path)), "Login precaches the school settings bundle");
assert.ok(workspaceAssets.some(path => settingsChunk.test(path)), "Missing offline school settings bundle");
const pages = workspaceAssets.filter(path => /^\/assets\/build\/(marks|attendance|dashboard|timetable|sync-review)-[\w-]{8}\.js$/.test(path));
assert.equal(pages.length, 5, "Missing deferred offline route bundles");
assert.ok(pages.every(path => !publicAssets.includes(path)));
const cachedWorkspace = `Promise.all(${JSON.stringify(workspaceAssets)}.map(async url => !!await caches.match(url)))`;

// Run the real edge handler with a deterministic Firebase verifier. The
// integration test does not use real accounts or call the live auth service.
const testToken = "fixture.verified.session";
const adminToken = "fixture.admin.session";
const verifier = "data:text/javascript," + encodeURIComponent(
  `export async function verifyFirebaseIdToken(token, { requiredRole } = {}) {
    if (token === "${adminToken}") return "test-admin";
    return !requiredRole && token === "${testToken}" ? "test-user" : null;
  }`,
);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "./lib/firestore-rest.ts" && context.parentURL?.endsWith("/security.ts")) {
      return { shortCircuit: true, url: verifier };
    }
    return nextResolve(specifier, context);
  },
});
const { default: security } = await import("../netlify/edge-functions/security.ts");
hooks.deregister();
globalThis.Netlify = { env: { get: () => undefined } };

const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };
let networkOutage = false;
const server = createServer(async (req, res) => {
  // Chromium's per-target offline emulation can leave service worker network
  // access intact. Drop loopback requests as well to test a real outage.
  if (networkOutage) {
    req.socket.destroy();
    return;
  }
  const request = new Request(new URL(req.url, "http://" + req.headers.host), {
    method: req.method, headers: req.headers,
  });
  const response = await security(request, { next: async () => {
    let path = new URL(request.url).pathname;
    if (path === "/admin" || /^\/admin-sign-in\/?$/.test(path)) path = "/admin/index.html";
    if (path === "/app/" || path === "/admin/") path += "index.html";
    if (path === "/status") path = "/status.html";
    if (!/^\/[\w./-]+$/.test(path) || path.includes("..")) return new Response(null, { status: 400 });
    try {
      const data = await readFile("dist" + path);
      return new Response(data, { headers: { "Content-Type": types[extname(path)] || "application/octet-stream" } });
    } catch { return new Response(null, { status: 404 }); }
  } });
  res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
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
  networkOutage = offline;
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
    // Carry an HTTP-only cookie from the edge fixture into the browser, as
    // the app would after its session exchange.
    const session = await call("Runtime.evaluate", {
      expression: `fetch("/_workspace-session", { method: "POST", headers: { Authorization: "Bearer ${testToken}" } }).then(r => r.status)`,
      awaitPromise: true, returnByValue: true,
    });
    assert.equal(session.result.value, 204);
    await call("Runtime.evaluate", { expression: 'navigator.serviceWorker.controller.postMessage({ type: "PRECACHE_WORKSPACE" })' });
    let status;
    for (let i = 0; i < 30; i++) {
      status = await workspaceStatus();
      if (status.every(Boolean)) break;
      await sleep(500);
    }
    assert.ok(status.every(Boolean), "Workspace warmup did not cache every asset");
    const denied = await call("Runtime.evaluate", {
      expression: `fetch("/_workspace-session", { method: "DELETE" }).then(() => fetch(${JSON.stringify(pages[0])})).then(r => r.status)`,
      awaitPromise: true, returnByValue: true,
    });
    assert.equal(denied.result.value, 401, "An online denial was served from the offline cache");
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

async function checkPublicEntry(path, expression) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.navigate", { url: base + path }, sessionId);
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const { result } = await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId);
    if (result.value) {
      await send("Target.closeTarget", { targetId });
      return;
    }
  }
  throw new Error("Public entry did not render: " + path);
}

try {
  const asset = base + pages[0];
  const generated = await readdir("dist/assets/build");
  for (const prefix of ["overview-", "export.worker-", "settings.service-"]) {
    const file = generated.find(name => name.startsWith(prefix));
    assert.ok(file, "Missing generated workspace asset: " + prefix);
    assert.equal((await fetch(base + "/assets/build/" + file, { method: "HEAD" })).status, 401);
  }
  for (const method of ["GET", "HEAD"]) {
    assert.equal((await fetch(asset, { method })).status, 401);
    assert.equal((await fetch(asset, { method, headers: { Cookie: "__Host-eeskia_workspace=forged.test.token" } })).status, 401);
  }
  const metadata = { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "script" };
  assert.equal((await fetch(asset, { headers: metadata })).status, 401);
  const recovery = publicAssets.find(path => path.includes("/emergency-freeze-"));
  assert.ok(recovery);
  assert.equal((await fetch(base + recovery)).status, 200);
  const signedIn = await fetch(asset, { headers: { Cookie: "__Host-eeskia_workspace=" + testToken } });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.headers.get("Cache-Control"), "private, no-store");
  for (const path of ["/admin", "/admin/", "/admin/index.html", "/%61dmin/"]) {
    for (const method of ["GET", "HEAD"]) {
      for (const token of [null, "forged.test.token", testToken]) {
        const headers = token ? { Cookie: "__Host-eeskia_workspace=" + token } : {};
        const denied = await fetch(base + path, { method, headers });
        assert.equal(denied.status, 404, `${method} ${path} exposed the admin entry`);
        assert.equal(denied.headers.get("Cache-Control"), "private, no-store");
      }
    }
  }
  const adminResponse = await fetch(base + "/admin/", {
    headers: { Cookie: "__Host-eeskia_workspace=" + adminToken },
  });
  assert.equal(adminResponse.status, 200);
  assert.equal(adminResponse.headers.get("Cache-Control"), "private, no-store");
  await checkPublicEntry("/admin-sign-in/", '!!document.querySelector("#admin-email")');
  await checkPublicEntry("/app/#/emergency-freeze", 'document.body?.textContent.includes("missing its security token")');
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
