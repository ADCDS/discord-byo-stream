// Unit tests for installer/host-hook.js: hooking Discord versions an update installs.
// The layouts are Discord's own, from its update packages: <root>/app-<version>/resources
// on Windows and Linux, <root>/app-<version>/Discord.app/Contents/Resources on macOS.
//   node test/host-hook-test.mjs
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { carryHookForward, hookResources, hostLayout } = createRequire(import.meta.url)("../installer/host-hook.js");

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
  if (!ok) failures++;
}
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
const work = fs.mkdtempSync(join(tmpdir(), "byo-host-hook-"));
const ENTRY = Buffer.from("// BYO Stream hook entry\n");

/** A Discord version as its updater leaves it, unhooked. */
function discordVersion(root, version, inner) {
  const res = join(root, `app-${version}`, inner);
  fs.mkdirSync(res, { recursive: true });
  fs.writeFileSync(join(res, "app.asar"), `DISCORD ${version}`);
  return res;
}
/** A version the installer hooked. */
function hookedVersion(root, version, inner) {
  const res = discordVersion(root, version, inner);
  hookResources(fs, res, ENTRY);
  return res;
}
const isHooked = (res, version) =>
  read(join(res, "app.asar")) === null &&
  read(join(res, "byo-stream.app.asar")) === `DISCORD ${version}` &&
  read(join(res, "app", "index.js")) === ENTRY.toString() &&
  read(join(res, "app", "package.json")) === '{"main":"./index.js"}\n';

try {
  // Windows and Linux.
  {
    const root = join(work, "linux", "discord");
    const running = hookedVersion(root, "1.0.171", "resources");
    const older = discordVersion(root, "1.0.99", "resources");
    const newer = discordVersion(root, "1.0.172", "resources");
    const muchNewer = discordVersion(root, "2.0.0", "resources");
    fs.mkdirSync(join(root, ".app-1.0.173.installing", "resources"), { recursive: true });
    fs.writeFileSync(join(root, ".app-1.0.173.installing", "resources", "app.asar"), "PARTIAL");
    fs.mkdirSync(join(root, "app-1.0.174", "resources"), { recursive: true }); // still being written

    const results = carryHookForward({ fs, resourcesPath: running, entry: ENTRY });
    check("a newer version is hooked", isHooked(newer, "1.0.172"), JSON.stringify(results));
    check("versions compare as numbers, not text", isHooked(muchNewer, "2.0.0"));
    check("an older version is left alone", read(join(older, "app.asar")) === "DISCORD 1.0.99" && !fs.existsSync(join(older, "app")));
    check("an install in progress is left alone", read(join(root, ".app-1.0.173.installing", "resources", "app.asar")) === "PARTIAL");
    check("an incomplete version is left alone", fs.readdirSync(join(root, "app-1.0.174", "resources")).length === 0);
    check("the running version stays hooked", isHooked(running, "1.0.171"));
    check("it reports what it hooked", results.length === 2 && results.every((r) => r.hooked), JSON.stringify(results));

    const again = carryHookForward({ fs, resourcesPath: running, entry: ENTRY });
    check("a second pass changes nothing", again.length === 0, JSON.stringify(again));

    // Discord repaired its files: a live app.asar is the current app again.
    fs.writeFileSync(join(newer, "app.asar"), "DISCORD 1.0.172");
    fs.writeFileSync(join(newer, "byo-stream.app.asar"), "STALE");
    carryHookForward({ fs, resourcesPath: running, entry: ENTRY });
    check("a restored app.asar replaces the kept copy", isHooked(newer, "1.0.172"));

    // A new BYO Stream hook entry reaches versions hooked earlier.
    const entry2 = Buffer.from("// BYO Stream hook entry, v2\n");
    carryHookForward({ fs, resourcesPath: running, entry: entry2 });
    check("an updated hook entry is rewritten", read(join(newer, "app", "index.js")) === entry2.toString());
  }

  // macOS with Discord's launcher: the app is a bundle inside each version folder.
  {
    const root = join(work, "Library", "Application Support", "discord");
    const inner = join("Discord.app", "Contents", "Resources");
    const running = hookedVersion(root, "0.0.425", inner);
    const newer = discordVersion(root, "0.0.426", inner);
    const renamed = discordVersion(root, "0.0.427", join("Discord Beta.app", "Contents", "Resources"));
    carryHookForward({ fs, resourcesPath: running, entry: ENTRY });
    check("macOS: the newer bundle is hooked", isHooked(newer, "0.0.426"));
    check("macOS: a renamed bundle is found", isHooked(renamed, "0.0.427"));
    check("macOS: layout read from the bundle", hostLayout(running)?.inner === inner && hostLayout(running)?.root === root);
  }

  // Discord.app in /Applications before the launcher: not a versioned copy.
  {
    const res = join(work, "Applications", "Discord.app", "Contents", "Resources");
    fs.mkdirSync(res, { recursive: true });
    check("macOS before the launcher: nothing to do", hostLayout(res) === null && carryHookForward({ fs, resourcesPath: res, entry: ENTRY }).length === 0);
  }

  // A failure leaves Discord's files as they were, and is reported.
  {
    const root = join(work, "blocked", "discord");
    const running = hookedVersion(root, "1.0.171", "resources");
    const newer = discordVersion(root, "1.0.172", "resources");
    fs.mkdirSync(join(newer, "app"));
    fs.writeFileSync(join(newer, "app", "package.json"), "x");
    fs.chmodSync(join(newer, "app"), 0o500);
    const results = carryHookForward({ fs, resourcesPath: running, entry: ENTRY });
    fs.chmodSync(join(newer, "app"), 0o700);
    // Root can write anywhere, and Windows ignores the mode: then the hook simply succeeds.
    const blocked = results.some((r) => r.error);
    check("a failed hook is reported", blocked || isHooked(newer, "1.0.172"), JSON.stringify(results));
    if (blocked) check("a failed hook leaves app.asar in place", read(join(newer, "app.asar")) === "DISCORD 1.0.172");
  }

  // A version that can't take the hook at all is left exactly as Discord made it.
  {
    const root = join(work, "readonly", "discord");
    const running = hookedVersion(root, "1.0.171", "resources");
    const newer = discordVersion(root, "1.0.172", "resources");
    fs.chmodSync(newer, 0o500);
    const results = carryHookForward({ fs, resourcesPath: running, entry: ENTRY });
    fs.chmodSync(newer, 0o700);
    if (results.some((r) => r.error)) {
      check("unwritable: app.asar untouched", read(join(newer, "app.asar")) === "DISCORD 1.0.172");
      check("unwritable: no hook folder left behind", !fs.existsSync(join(newer, "app")));
    } else {
      check("unwritable folder (writable as root): hooked instead", isHooked(newer, "1.0.172"));
    }
  }
} catch (error) {
  check("test ran to completion", false, error.stack);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
