import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { publicKey, verify } from "../src/minisign.mjs";
import { check, compare, parseVersion, pick, request, runnerTarget } from "../src/main.mjs";

const fixtures = new URL("./fixtures/", import.meta.url);

test("a signature from asterune-release checks, and a changed file does not", async () => {
  const key = publicKey(await fs.readFile(new URL("test-key.pub", fixtures), "utf8"));
  const data = await fs.readFile(new URL("SHA256SUMS", fixtures));
  const signature = await fs.readFile(new URL("SHA256SUMS.minisig", fixtures), "utf8");
  assert.equal(verify(data, signature, key), "file:SHA256SUMS");
  const changed = Buffer.concat([data, Buffer.from("x")]);
  assert.throws(() => verify(changed, signature, key), /does not match/);
  const forged = signature.replace("trusted comment: file:SHA256SUMS", "trusted comment: file:OTHER");
  assert.throws(() => verify(data, forged, key), /trusted comment/);
});

test("a manifest checks only for its own channel", async () => {
  const key = publicKey(await fs.readFile(new URL("manifest-key.pub", fixtures), "utf8"));
  const bytes = await fs.readFile(new URL("stable.json", fixtures));
  const signature = await fs.readFile(new URL("stable.json.minisig", fixtures), "utf8");
  assert.equal(check(bytes, signature, key, "stable").channel, "stable");
  assert.throws(() => check(bytes, signature, key, "beta"), /not beta/);
  assert.throws(() => check(bytes, signature, key, "stable", Date.parse("2040-01-01")), /expired/);
});

test("versions order as the engine orders them", () => {
  const order = [
    "26.1.0-dev",
    "26.1.0-nightly.20261201",
    "26.1.0-nightly.20261201.2",
    "26.1.0-nightly.20261202",
    "26.1.0-beta.1",
    "26.1.0-beta.2",
    "26.1.0-beta.10",
    "26.1.0",
    "26.1.1",
    "26.2.0-nightly.20261206+a1b2c3d",
    "26.2.0",
  ];
  for (let i = 1; i < order.length; i++) {
    assert.ok(compare(parseVersion(order[i - 1]), parseVersion(order[i])) < 0, `${order[i - 1]} < ${order[i]}`);
  }
});

test("version: names a channel, a release line or a build", () => {
  assert.deepEqual(request("beta"), { channel: "beta", kind: "latest" });
  assert.deepEqual(request("26.1"), { channel: "stable", kind: "line", line: "26.1" });
  assert.equal(request("26.2.0-beta.2").channel, "beta");
  assert.equal(request("v26.1.3").kind, "exact");
  assert.throws(() => request("latest"), /not stable/);
});

test("a release is picked from what the channel still offers", () => {
  const manifest = {
    channel: "stable",
    latest: { version: "26.2.0" },
    previous: [{ version: "26.1.3" }, { version: "26.1.2" }, { version: "26.1.1" }],
    yanked: [{ version: "26.1.3", reason: "broke saves" }],
  };
  assert.equal(pick(manifest, request("stable")).version, "26.2.0");
  assert.equal(pick(manifest, request("26.1")).version, "26.1.2");
  assert.equal(pick(manifest, request("26.1.1")).version, "26.1.1");
  assert.throws(() => pick(manifest, request("26.1.3")), /withdrawn/);
  assert.throws(() => pick(manifest, request("25.4.0")), /does not offer/);
});

test("the runner's target", () => {
  assert.equal(runnerTarget("linux", "x64"), "linux-x86_64");
  assert.equal(runnerTarget("darwin", "arm64"), "macos-aarch64");
  assert.equal(runnerTarget("win32", "x64"), "windows-x86_64");
});
