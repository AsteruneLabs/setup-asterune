import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { publicKey, verify } from "./minisign.mjs";

const SERVICES = ["https://updates.asterune.com", "https://asterunelabs.github.io/asterune-updates"];
const CHANNELS = ["stable", "beta", "nightly"];
const here = path.dirname(fileURLToPath(import.meta.url));

function input(name, fallback = "") {
  const value = process.env[`INPUT_${name.toUpperCase().replace(/[ -]/g, "_")}`];
  return value === undefined || value.trim() === "" ? fallback : value.trim();
}

async function output(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  const line = `${name}<<EOF_${name}\n${value}\nEOF_${name}\n`;
  if (file) await fs.appendFile(file, line);
  else console.log(`${name}=${value}`);
}

export function runnerTarget(platform = process.platform, arch = process.arch) {
  const system = { linux: "linux", darwin: "macos", win32: "windows" }[platform];
  const cpu = { x64: "x86_64", arm64: "aarch64" }[arch];
  if (!system || !cpu) throw new Error(`Asterune has no build for ${platform} ${arch}`);
  return `${system}-${cpu}`;
}

export function parseVersion(text) {
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-(?:(dev)|beta\.(\d+)|nightly\.(\d{8})(?:\.(\d+))?))?(?:\+.*)?$/.exec(text);
  if (!match) return null;
  const [, year, release, patch, dev, beta, date, nth] = match;
  const pre = dev ? "dev" : beta ? "beta" : date ? "nightly" : null;
  return {
    text: text.split("+")[0],
    parts: [Number(year), Number(release), Number(patch)],
    pre,
    rank: beta ? [Number(beta), 0] : date ? [Number(date), Number(nth ?? 1)] : [0, 0],
  };
}

const PRE_ORDER = { dev: 0, nightly: 1, beta: 2 };

export function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a.parts[i] !== b.parts[i]) return a.parts[i] - b.parts[i];
  const order = (version) => (version.pre === null ? 3 : PRE_ORDER[version.pre]);
  if (order(a) !== order(b)) return order(a) - order(b);
  return a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1];
}

export function request(text) {
  if (CHANNELS.includes(text)) return { channel: text, kind: "latest" };
  if (/^\d+\.\d+$/.test(text)) return { channel: "stable", kind: "line", line: text };
  const version = parseVersion(text.replace(/^v/, ""));
  if (!version) throw new Error(`version: ${JSON.stringify(text)} is not stable, beta, nightly, YY.R or a version`);
  const channel = version.pre === "beta" ? "beta" : version.pre === "nightly" ? "nightly" : "stable";
  return { channel, kind: "exact", version };
}

export function pick(manifest, wanted) {
  const offered = [manifest.latest, ...(manifest.previous ?? [])].filter(Boolean);
  const yanked = new Set((manifest.yanked ?? []).map((yank) => yank.version));
  const usable = offered.filter((release) => !yanked.has(release.version));
  let found;
  if (wanted.kind === "latest") {
    found = usable[0];
  } else if (wanted.kind === "line") {
    found = usable
      .filter((release) => release.version.startsWith(`${wanted.line}.`))
      .sort((a, b) => compare(parseVersion(b.version), parseVersion(a.version)))[0];
  } else {
    if (yanked.has(wanted.version.text)) throw new Error(`${wanted.version.text} was withdrawn`);
    found = usable.find((release) => release.version === wanted.version.text);
  }
  if (!found) {
    const names = usable.map((release) => release.version).join(", ") || "none";
    throw new Error(`the ${manifest.channel} channel does not offer that (it has ${names})`);
  }
  return found;
}

export function check(bytes, signature, key, channel, now = Date.now()) {
  verify(bytes, signature, key);
  const manifest = JSON.parse(bytes.toString("utf8"));
  if (manifest.schema !== 1) throw new Error(`manifest schema ${manifest.schema} is not one this action reads`);
  if (manifest.channel !== channel) throw new Error(`the manifest is for ${manifest.channel}, not ${channel}`);
  if (Date.parse(manifest.expires) < now) throw new Error(`the manifest expired at ${manifest.expires}`);
  return manifest;
}

async function fetchBytes(url) {
  const response = await fetch(url, { headers: { "User-Agent": "setup-asterune" } });
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
  return Buffer.from(await response.arrayBuffer());
}

async function manifestFor(channel, key) {
  const base = input("update-url");
  const services = base ? [base.replace(/\/$/, "")] : SERVICES;
  let last;
  for (const service of services) {
    try {
      const bytes = await fetchBytes(`${service}/channels/${channel}.json`);
      const signature = (await fetchBytes(`${service}/channels/${channel}.json.minisig`)).toString("utf8");
      return check(bytes, signature, key, channel);
    } catch (error) {
      last = error;
      console.log(`::warning::${service}: ${error.message}`);
    }
  }
  throw last ?? new Error("no update service answered");
}

async function readKey() {
  const given = input("public-key");
  const text = given || (await fs.readFile(path.join(here, "..", "updates.pub"), "utf8").catch(() => ""));
  if (!text) throw new Error("no public key: updates.pub is missing from the action (and no public-key input)");
  return publicKey(text);
}

async function resolve() {
  const wanted = request(input("version", "stable"));
  const target = runnerTarget();
  const manifest = await manifestFor(wanted.channel, await readKey());
  const release = pick(manifest, wanted);
  const files = release.targets?.[target]?.full;
  if (!files?.cli) throw new Error(`${release.version} has no CLI for ${target}`);
  const plan = [{ kind: "cli", ...files.cli }];
  const templates = input("templates", "")
    .split(/[\s,]+/)
    .filter(Boolean);
  for (const wantedTarget of templates) {
    const found = release.targets?.[wantedTarget]?.full;
    if (!found) throw new Error(`${release.version} has no build for ${wantedTarget}`);
    for (const kind of ["player-template", "server-template"]) {
      if (found[kind]) plan.push({ kind, target: wantedTarget, ...found[kind] });
    }
  }
  const digest = crypto.createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 16);
  await output("version", release.version);
  await output("channel", wanted.channel);
  await output("target", target);
  await output("key", `asterune-${release.version}-${target}-${digest}`);
  await output("plan", JSON.stringify(plan));
  console.log(`Asterune ${release.version} (${wanted.channel}) for ${target}`);
}

function unpack(file, into) {
  if (file.endsWith(".zip")) {
    execFileSync("tar", ["-xf", file, "-C", into], { stdio: "inherit" });
  } else if (file.endsWith(".tar.zst")) {
    const tar = file.slice(0, -".zst".length);
    execFileSync("zstd", ["-d", "-q", "-f", file, "-o", tar], { stdio: "inherit" });
    execFileSync("tar", ["-xf", tar, "-C", into], { stdio: "inherit" });
  } else {
    execFileSync("tar", ["-xzf", file, "-C", into], { stdio: "inherit" });
  }
}

async function install() {
  const dir = input("dir") || path.join(process.env.RUNNER_TOOL_CACHE ?? os.tmpdir(), "asterune");
  const plan = JSON.parse(input("plan"));
  const restored = input("restored") === "true";
  await fs.mkdir(dir, { recursive: true });
  if (!restored) {
    const downloads = path.join(dir, ".downloads");
    await fs.mkdir(downloads, { recursive: true });
    for (const item of plan) {
      const name = decodeURIComponent(new URL(item.url).pathname.split("/").pop());
      const bytes = await fetchBytes(item.url);
      if (bytes.length !== item.size) throw new Error(`${name}: ${bytes.length} bytes, the manifest says ${item.size}`);
      const sum = crypto.createHash("sha256").update(bytes).digest("hex");
      if (sum !== item.sha256) throw new Error(`${name}: sha256 ${sum}, the manifest says ${item.sha256}`);
      const file = path.join(downloads, name);
      await fs.writeFile(file, bytes);
      unpack(file, dir);
      console.log(`${name} (${(bytes.length / 1048576).toFixed(1)} MiB)`);
    }
    await fs.rm(downloads, { recursive: true, force: true });
  }
  const binary = path.join(dir, process.platform === "win32" ? "asterune.exe" : "asterune");
  if (process.platform !== "win32") await fs.chmod(binary, 0o755);
  if (process.env.GITHUB_PATH) await fs.appendFile(process.env.GITHUB_PATH, `${dir}\n`);
  const env = [];
  for (const [folder, variable] of [
    ["player-templates", "ASTERUNE_PLAYER_TEMPLATES"],
    ["server-templates", "ASTERUNE_SERVER_TEMPLATES"],
  ]) {
    const full = path.join(dir, folder);
    if (await fs.stat(full).then(() => true, () => false)) env.push(`${variable}=${full}`);
  }
  if (process.env.GITHUB_ENV && env.length) await fs.appendFile(process.env.GITHUB_ENV, `${env.join("\n")}\n`);
  await output("path", binary);
  console.log(execFileSync(binary, ["--version"]).toString().trim());
}

const command = process.argv[2];
if (command === "resolve") await resolve();
else if (command === "install") await install();
else if (command !== undefined) throw new Error(`unknown command ${command}`);
