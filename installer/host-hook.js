// Keeps BYO Stream through Discord updates. Discord installs each update as a new
// app-<version> folder next to the running one (on macOS with Discord's launcher, a
// Discord.app inside it) and starts that one next time, without the hook. main.js
// calls carryHookForward while Discord runs and as it quits, so the newer version is
// hooked before it ever starts. Plain Node, so the tests can run it without Electron.
const path = require("node:path");

const HOST_DIR = /^app-(\d+)\.(\d+)\.(\d+)$/;
const PACKAGE_JSON = '{"main":"./index.js"}\n';

function versionOf(name) {
  const match = HOST_DIR.exec(name);
  return match ? match.slice(1).map(Number) : null;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * Where Discord keeps its versions, from the running copy's resources folder:
 * { root, version, inner }, inner being the resources folder relative to app-<version>.
 * Null when this copy isn't one of them, as with Discord.app in /Applications before
 * Discord's launcher, which macOS's background helper looks after instead.
 */
function hostLayout(resourcesPath) {
  let dir = path.resolve(resourcesPath);
  while (dir !== path.dirname(dir)) {
    const version = versionOf(path.basename(dir));
    if (version) return { root: path.dirname(dir), version, inner: path.relative(dir, path.resolve(resourcesPath)) };
    dir = path.dirname(dir);
  }
  return null;
}

/** A newer version's resources folder. On macOS its bundle may have another name. */
function resourcesIn(fs, hostDir, inner) {
  const direct = path.join(hostDir, inner);
  if (fs.existsSync(direct)) return direct;
  const bundle = /\.app$/.test(inner.split(/[\\/]/)[0]) ? fs.readdirSync(hostDir).find((name) => name.endsWith(".app")) : null;
  return bundle ? path.join(hostDir, bundle, "Contents", "Resources") : direct;
}

function sameContents(fs, file, contents) {
  try {
    return fs.readFileSync(file).equals(contents);
  } catch {
    return false;
  }
}

/**
 * The installers' hook, for one resources folder: Discord's app.asar is kept as
 * byo-stream.app.asar and app/ starts BYO Stream before it. Returns true if it
 * changed anything. On failure the folder is left as Discord had it.
 */
function hookResources(fs, res, entry) {
  const live = path.join(res, "app.asar");
  const kept = path.join(res, "byo-stream.app.asar");
  const appDir = path.join(res, "app");
  const hasLive = fs.existsSync(live);
  if (!hasLive && !fs.existsSync(kept)) return false; // not a complete Discord (yet)
  if (!hasLive && sameContents(fs, path.join(appDir, "index.js"), entry) && sameContents(fs, path.join(appDir, "package.json"), Buffer.from(PACKAGE_JSON))) {
    return false;
  }
  // The hook goes in first and Discord's app.asar moves last, so a failure never
  // leaves Discord without its app.
  const created = !fs.existsSync(appDir);
  try {
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, "package.json"), PACKAGE_JSON);
    fs.writeFileSync(path.join(appDir, "index.js"), entry);
    // A live app.asar is always Discord's current app, so any kept copy is stale.
    // Renaming replaces it in one step.
    if (hasLive) fs.renameSync(live, kept);
  } catch (error) {
    if (created) fs.rmSync(appDir, { recursive: true, force: true });
    throw error;
  }
  return true;
}

/**
 * Hooks every Discord version newer than the running one. fs must be Electron's
 * original-fs inside Discord: its regular fs treats .asar archives as folders.
 * Returns what it did: [{ version, hooked } | { version, error }].
 */
function carryHookForward({ fs, resourcesPath, entry }) {
  const layout = hostLayout(resourcesPath);
  if (!layout) return [];
  const results = [];
  for (const name of fs.readdirSync(layout.root)) {
    const version = versionOf(name);
    if (!version || compareVersions(version, layout.version) <= 0) continue;
    const label = version.join(".");
    try {
      const res = resourcesIn(fs, path.join(layout.root, name), layout.inner);
      if (hookResources(fs, res, entry)) results.push({ version: label, hooked: res });
    } catch (error) {
      results.push({ version: label, error: error.message });
    }
  }
  return results;
}

module.exports = { carryHookForward, hookResources, hostLayout };
