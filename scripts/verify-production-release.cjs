// Run via npm with Firebase CLI installed and its production operator signed in.
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const project = "jss-management-system";
const normalize = text => text.replace(/\r\n/g, "\n").trimEnd();
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();

async function verify() {
  const commit = git("rev-parse", "HEAD");
  const source = normalize(git("show", commit + ":firestore.rules"));
  if (source !== normalize(fs.readFileSync("firestore.rules", "utf8"))) throw Error("The working rules differ from the release commit.");
  const build = await fetch("https://eeskia.iskify360.tech/version.json", { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!build.ok || !(await build.json()).buildId?.endsWith("." + commit)) throw Error("The production app does not match this commit.");
  if (process.argv.includes("--app-only")) return;
  const root = execFileSync(process.execPath, [process.env.npm_execpath, "root", "-g"], { encoding: "utf8" }).trim();
  const lib = path.join(root, "firebase-tools/lib");
  const auth = require(path.join(lib, "auth.js"));
  const options = { project };
  const account = auth.selectAccount(undefined, process.cwd());
  if (!account) throw Error("Sign into the Firebase CLI with the production operator account.");
  auth.setActiveAccount(options, account);
  await require(path.join(lib, "requireAuth.js")).requireAuth(options);
  const token = await require(path.join(lib, "apiv2.js")).getAccessToken();
  const get = async resource => {
    const response = await fetch("https://firebaserules.googleapis.com/v1/" + resource, {
      headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error("Rules verification returned HTTP " + response.status);
    return response.json();
  };
  const release = await get("projects/" + project + "/releases/cloud.firestore");
  const ruleset = await get(release.rulesetName);
  const file = ruleset.source.files.find(entry => entry.name === "firestore.rules");
  if (!file || normalize(file.content) !== source) throw Error("The production Firestore policy differs from the deployed app commit.");
  console.log("Verified production app and Firestore rules", commit, release.rulesetName);
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
