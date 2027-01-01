import crypto from "node:crypto";

// ASN.1 DER SubjectPublicKeyInfo header for a 32-byte Ed25519 public key.
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function ed25519(raw) {
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

export function publicKey(text) {
  const line = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith("untrusted comment:"))[0];
  const bytes = Buffer.from(line ?? "", "base64");
  if (bytes.length !== 42 || bytes.subarray(0, 2).toString() !== "Ed") {
    throw new Error("not a minisign public key");
  }
  return { id: bytes.subarray(2, 10), key: ed25519(bytes.subarray(10)) };
}

export function verify(data, signature, key) {
  const lines = signature.split(/\r?\n/);
  if (lines.length < 4 || !lines[2].startsWith("trusted comment: ")) {
    throw new Error("not a minisign signature");
  }
  const sig = Buffer.from(lines[1].trim(), "base64");
  if (sig.length !== 74) throw new Error("not a minisign signature");
  const algorithm = sig.subarray(0, 2).toString();
  if (!sig.subarray(2, 10).equals(key.id)) throw new Error("signed with another key");
  let message;
  if (algorithm === "ED") {
    message = crypto.createHash("blake2b512").update(data).digest();
  } else if (algorithm === "Ed") {
    message = data;
  } else {
    throw new Error(`unknown signature algorithm ${JSON.stringify(algorithm)}`);
  }
  if (!crypto.verify(null, message, key.key, sig.subarray(10))) {
    throw new Error("the signature does not match");
  }
  const trusted = lines[2].slice("trusted comment: ".length);
  const global = Buffer.from(lines[3].trim(), "base64");
  if (!crypto.verify(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted)]), key.key, global)) {
    throw new Error("the trusted comment's signature does not match");
  }
  return trusted;
}
