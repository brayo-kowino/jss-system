import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import JavaScriptObfuscator from "javascript-obfuscator";

const root = fileURLToPath(new URL(".", import.meta.url));

const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const appVersion = pkg.version || "1.0.0";
let gitCommit = process.env.COMMIT_REF || "";
if (!gitCommit) {
  try {
    gitCommit = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    gitCommit = "";
  }
}
const buildTimestamp = Date.now();
const buildId = `${appVersion}.${gitCommit || buildTimestamp.toString(36)}`;
const buildTime = new Date().toISOString();

function versionTrackerPlugin() {
  const loginFiles = new Set();
  const workspaceFiles = new Set();
  const publicFiles = new Set();
  return {
    name: "version-tracker",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?", 1)[0] === "/version.json") {
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
          res.end(
            JSON.stringify(
              {
                version: appVersion,
                buildId,
                builtAt: buildTime,
                dev: true,
              },
              null,
              2
            )
          );
          return;
        }
        next();
      });
    },
    writeBundle(_options, bundle) {
      // Include the static dependencies of the entry and the modules bootApp loads.
      const loginEntries = new Set(["app", "router", "auth.service", "login", "asset-preloader", "maintenance.service", "public-school.service"]);
      const publicEntries = new Set([
        ...loginEntries, "landing", "dataProtection", "terms", "support", "status", "admin", "emergency-freeze",
        "shared-timetable", "change-password", "signout-modal", "vendor-jspdf",
      ]);
      const workspaceEntries = new Set([
        "dashboard", "attendance", "marks", "timetable", "sync-review", "command-palette", "classwork-sync",
        "subscription.service", "subscription-locked", "shell", "modal", "utils", "vendor-chart"]);
      function include(file, files) {
        const part = bundle[file];
        if (!part || files.has(file)) return;
        files.add(file);
        if (part.type !== "chunk") return;
        const { importedCss = [], importedAssets = [] } = part.viteMetadata || {};
        for (const dependency of [...part.imports, ...importedCss, ...importedAssets]) include(dependency, files);
      }
      for (const [file, part] of Object.entries(bundle)) {
        if (part.type !== "chunk") continue;
        if (loginEntries.has(part.name)) include(file, loginFiles);
        if (publicEntries.has(part.name)) include(file, publicFiles);
        if (workspaceEntries.has(part.name) && (part.name !== "shell"
          || part.facadeModuleId?.replaceAll("\\", "/").endsWith("/js/components/shell.js"))) {
          include(file, workspaceFiles);
        }
      }
    },
    generateBundle(_options, bundle) {
      const pdfEngines = Object.fromEntries(Object.values(bundle)
        .filter((entry) => entry.type === "chunk" && ["vendor-html2canvas", "vendor-jspdf"].includes(entry.name))
        .map((entry) => [entry.name.slice("vendor-".length), "/" + entry.fileName]));
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify(
          {
            version: appVersion,
            buildId,
            builtAt: buildTime,
            pdfEngines,
          },
          null,
          2
        ),
      });
    },
    closeBundle() {
      // Stamp the exact buildId into dist/sw.js so the service worker gets a fresh byte fingerprint
      const swDistPath = resolve(root, "dist/sw.js");
      if (existsSync(swDistPath)) {
        let swContent = readFileSync(swDistPath, "utf8");
        swContent = swContent.replace(
          /const CACHE_VERSION = ["'][^"']+["'];/,
          `const CACHE_VERSION = "eeskia-${buildId}-${buildTimestamp}";`
        );
        // Include styles linked directly by the HTML, even when Vite emits them separately.
        const html = readFileSync(resolve(root, "dist/app/index.html"), "utf8");
        for (const [, file] of html.matchAll(/<link\b[^>]*href="\/(assets\/[^"?]+\.css)"/g)) loginFiles.add(file);
        for (const page of ["index.html", "admin/index.html", "data-protection.html", "terms-of-service.html", "support.html", "status.html"]) {
          const markup = readFileSync(resolve(root, "dist", page), "utf8");
          for (const [, file] of markup.matchAll(/<link\b[^>]*href="\/(assets\/[^"?]+\.css)"/g)) publicFiles.add(file);
        }
        for (const file of loginFiles) publicFiles.add(file);
        const workspaceOnly = /\/(?:shell|offline-workspace|settings\.service|dashboard|marks|attendance|timetable|export\.worker|overview)-[\w-]{8}\.js$/;
        const leakedAsset = [...publicFiles].find(file => workspaceOnly.test(file));
        if (leakedAsset) throw new Error("A workspace-only bundle is needed before sign-in: " + leakedAsset);
        writeFileSync(resolve(root, "dist/workspace-asset-access.json"), JSON.stringify([...publicFiles].map(file => "/" + file)));
        for (const file of [...loginFiles, ...workspaceFiles]) {
          if (!existsSync(resolve(root, "dist", file))) throw new Error("Missing offline file " + file);
        }
        const assets = Array.from(loginFiles, file => "/" + file);
        const workspace = [...workspaceFiles].filter(file => !loginFiles.has(file)).map(file => "/" + file);
        if (!assets.some(file => file.startsWith("/assets/build/app-"))) throw new Error("Missing offline entry point");
        const sdk = readFileSync(resolve(root, "js/firebase-config.js"), "utf8")
          .match(/https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/firebase-[\w-]+\.js/g);
        if (!assets.length || !sdk?.length) throw new Error("Offline precache manifest is empty");
        swContent = swContent.replace("const BUILD_ASSETS = [];", "const BUILD_ASSETS = " + JSON.stringify([...assets, ...new Set(sdk)]) + ";");
        swContent = swContent.replace("const PUBLIC_BUILD_ASSETS = [];", "const PUBLIC_BUILD_ASSETS = " + JSON.stringify([...publicFiles].map(file => "/" + file)) + ";");
        swContent = swContent.replace("const WORKSPACE_ASSETS = [];", "const WORKSPACE_ASSETS = " + JSON.stringify(workspace) + ";");
        writeFileSync(swDistPath, swContent, "utf8");
      }
    },
  };
}

// --------------------------------------------------------------------------
// These are already-whitelisted (in netlify.toml's CSP script-src) CDN ESM
// imports the app loads straight from the browser: Firebase's modular SDK
// from gstatic, and Chart.js from jsdelivr's +esm build. Bundling them would
// mean either vendoring a copy (drifts from the pinned CDN version, doubles
// bundle size) or breaking their own internal dynamic-import graphs. Keeping
// them external leaves the existing runtime behavior (and CSP) untouched -
// Rollup emits the same bare `import ... from "https://...` specifier as-is,
// and the browser resolves it exactly like it does today.
// --------------------------------------------------------------------------
const isExternalUrl = (id) => /^https?:\/\//.test(id);

// --------------------------------------------------------------------------
// Obfuscation pass, applied to our own code only (never to the untouched
// CDN imports above, since those aren't part of the bundle). Runs *after*
// esbuild's minification as a separate Rollup output pass.
//
// Settings are deliberately conservative:
//   - no `selfDefending` / `debugProtection` — both rely on generating code
//     that runs through `Function(...)`, which needs 'unsafe-eval' in CSP
//     script-src. This app's CSP intentionally has no such allowance (see
//     netlify.toml / security.ts), so anything requiring it would just
//     throw at runtime.
//   - `stringArray: true` with a runtime unpacking function is fine — it's
//     plain generated code, no eval involved.
// --------------------------------------------------------------------------
function obfuscatorPlugin() {
  return {
    name: "obfuscate-chunks",
    // IMPORTANT: this must run in generateBundle, not renderChunk.
    //
    // Rollup resolves cross-chunk references (e.g. the filename inside a
    // dynamic `import("./router-<hash>.js")`) via internal placeholder
    // tokens like `!~{008}~` that get swapped for the real content hash in
    // a final literal find-and-replace pass over each chunk's rendered
    // code - a pass that runs *after* every plugin's renderChunk hook, once
    // every chunk's final hash is known.
    //
    // This plugin's string-array obfuscation feature doesn't know that
    // convention - it treats a dynamic import's specifier as just another
    // string literal to sweep into its encoded/rotated string array. Doing
    // that in renderChunk meant the literal `!~{008}~` text got encoded
    // into the array *before* Rollup's placeholder pass ran, so the
    // placeholder text Rollup was searching for no longer existed anywhere
    // in the chunk verbatim - it silently failed to substitute, and the
    // unresolved placeholder shipped straight to production, breaking
    // every dynamically-imported chunk (auth.service.js, router.js, etc.)
    // with a 404.
    //
    // generateBundle runs after that substitution, so by the time this
    // hook sees the code, every import specifier - static or dynamic - is
    // already the real final filename, and obfuscating it is safe.
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        const asset = bundle[fileName];
        if (asset.type !== "chunk" || !fileName.endsWith(".js")) continue;
        // Skip third-party vendor chunks - they are already minified and obfuscating
        // open-source libraries drastically slows down build time and bloats bundle sizes.
        if (asset.name?.startsWith("vendor-") || fileName.includes("vendor-")) continue;
        const result = JavaScriptObfuscator.obfuscate(asset.code, {
          compact: true,
          controlFlowFlattening: false,
          deadCodeInjection: false,
          stringArray: true,
          stringArrayEncoding: ["base64"],
          stringArrayThreshold: 0.75,
          rotateStringArray: true,
          shuffleStringArray: true,
          splitStrings: true,
          selfDefending: false, // needs 'unsafe-eval' — CSP doesn't allow it
          debugProtection: false, // same reason
          disableConsoleOutput: false, // app relies on console for its own error/audit paths
          numbersToExpressions: true,
          simplify: true,
          identifierNamesGenerator: "hexadecimal",
          renameGlobals: false,
          target: "browser",
        });
        asset.code = result.getObfuscatedCode();
      }
    },
  };
}

export default {
  root,
  publicDir: "public",
  worker: {
    format: "es",
    rollupOptions: {
      output: {
        entryFileNames: "assets/build/[name]-[hash].js",
        chunkFileNames: "assets/build/[name]-[hash].js",
        assetFileNames: "assets/build/[name]-[hash][extname]",
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // app.js uses top-level await, which needs ES2022+. The Firebase v10
    // modular SDK and Chart.js (loaded externally, see below) already
    // require a modern evergreen browser, so this doesn't drop support for
    // anything the app didn't already require.
    target: "es2022",
    // The CSP nonce edge function (netlify/edge-functions/security.ts) only
    // stamps nonce="..." onto <script> tags. <link rel="modulepreload">
    // tags aren't <script> tags, and browser enforcement of script-src
    // against modulepreload fetches is inconsistent - so leaving Vite's
    // default modulepreload injection on would risk those preloads being
    // silently blocked (or silently allowed, browser-dependently) under
    // this CSP. Turning it off means the module graph is instead resolved
    // purely through the dynamic `import()` chain already in app.js/
    // router.js - imports triggered from an already nonce-permitted script
    // are trusted transitively and don't need their own nonce, which is
    // exactly what this app already relies on today. Slightly less
    // eager prefetching, zero CSP ambiguity.
    modulePreload: false,
    assetsInlineLimit: 0, // keep every asset as a real file (predictable paths, no surprise inlining)
    sourcemap: false, // no sourcemaps in a build meant to obfuscate the output
    minify: "esbuild",
    cssMinify: true,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        landing: resolve(root, "index.html"),
        app: resolve(root, "app/index.html"),
        admin: resolve(root, "admin/index.html"),
        dataProtection: resolve(root, "data-protection.html"),
        terms: resolve(root, "terms-of-service.html"),
        support: resolve(root, "support.html"),
        status: resolve(root, "status.html"),
      },
      external: isExternalUrl,
      output: {
        // Use a separate namespace from legacy public files and bundles that
        // might still be in a browser's HTTP cache from an older deployment.
        entryFileNames: "assets/build/[name]-[hash].js",
        chunkFileNames: "assets/build/[name]-[hash].js",
        assetFileNames: "assets/build/[name]-[hash][extname]",
        manualChunks(id) {
          if (id.includes("preload-helper")) return "preload-helper";
          if (id.includes("node_modules/xlsx")) return "vendor-xlsx";
          if (id.includes("node_modules/jspdf")) return "vendor-jspdf";
          if (id.includes("node_modules/html2canvas-pro") || id.includes("node_modules/html2canvas")) return "vendor-html2canvas";
          if (id.includes("node_modules/chart.js")) return "vendor-chart";
          if (id.includes("node_modules/jszip")) return "vendor-jszip";
          if (id.includes("node_modules/flatpickr")) return "vendor-flatpickr";
        },
      },
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILD_ID__: JSON.stringify(buildId),
    __APP_BUILD_TIME__: JSON.stringify(buildTime),
  },
  plugins: [versionTrackerPlugin(), obfuscatorPlugin()],
};
