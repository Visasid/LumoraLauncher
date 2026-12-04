import { createPrivateKey, createPublicKey, createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { createReadStream, constants, copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const appId = "com.lumora.launcher";
const maxExeSize = 512 * 1024 * 1024;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][a-zA-Z0-9-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][a-zA-Z0-9-]*))*))?$/;
const releaseRepo = /^[\w.-]+\/[\w.-]+$/;
const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n");

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function versionInfo() {
  const [version, major, minor, patch, prerelease] =
    readFileSync("src-tauri/Cargo.toml", "utf8").match(/^version = "([^"]+)"$/m)?.[1]?.match(semver) ?? [];
  requireValue(version && [major, minor, patch].every(number => Number(number) <= 65535),
    "Set a Windows-compatible SemVer without build metadata in src-tauri/Cargo.toml.");
  const schema = Number(readFileSync("src-tauri/src/db.rs", "utf8").match(/^pub\(crate\) const SCHEMA_VERSION: i64 = ([1-9]\d*);$/m)?.[1]);
  requireValue(Number.isSafeInteger(schema), "SQLite schema version is missing.");
  return { version, schema, prerelease: Boolean(prerelease) };
}

function verifyVersion(version) {
  const config = readJson("src-tauri/tauri.conf.json");
  const lock = readJson("package-lock.json");
  requireValue(config.identifier === appId && config.version === "../package.json"
    && readJson("package.json").version === version
    && lock.version === version && lock.packages[""].version === version, "Run release:prepare -- sync.");
}

function trust() {
  const repository = process.env.LUMORA_RELEASE_REPOSITORY;
  requireValue(releaseRepo.test(repository ?? "") && repository.split("/").every(part => part !== "." && part !== ".."),
    "Set LUMORA_RELEASE_REPOSITORY to the public release repository (owner/name).");
  const point = Buffer.from(process.env.LUMORA_UPDATE_PUBLIC_KEY ?? "", "base64");
  requireValue(point.length === 64, "Set LUMORA_UPDATE_PUBLIC_KEY to the generated verification key.");
  const x = point.subarray(0, 32).toString("base64url");
  const y = point.subarray(32).toString("base64url");
  return { point, root: "https://github.com/" + repository + "/releases", key: createPublicKey({ key: { kty: "EC", crv: "P-256", x, y }, format: "jwk" }) };
}

function publicPoint(publicKey) {
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
  requireValue(kty === "EC" && crv === "P-256", "Use a P-256 update key.");
  return Buffer.concat([Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
}

function executable(path, version, repository, point) {
  const file = resolve(path);
  const size = statSync(file).size;
  requireValue(size > 0 && size <= maxExeSize, "Portable executable size is invalid.");
  const command = "$i = [Diagnostics.FileVersionInfo]::GetVersionInfo($env:LUMORA_PACK_EXE_PATH); ConvertTo-Json -Compress -InputObject @($i.ProductName, $i.FileVersion)";
  const fields = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", env: { SystemRoot: process.env.SystemRoot, Path: process.env.Path, LUMORA_PACK_EXE_PATH: file } }));
  requireValue(fields[0] === "Lumora" && fields[1] === version, "Portable EXE identity or version does not match the release.");
  const binary = readFileSync(file);
  const pe = binary.length >= 64 && binary.readUInt32LE(60);
  requireValue(pe && pe >= 64 && pe <= binary.length - 6
    && binary.readUInt16LE(0) === 0x5a4d && binary.readUInt32LE(pe) === 0x4550
    && binary.readUInt16LE(pe + 4) === 0x8664, "Expected a Windows x64 PE executable.");
  requireValue(binary.includes(repository) && binary.includes(point.toString("base64")),
    "Build the portable EXE with the configured repository and verification key before signing.");
  return size;
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function urls(root, version) {
  return { url: root + "/download/v" + version + "/Lumora.exe", releaseUrl: root + "/tag/v" + version };
}

async function pack(exe, notes, directory) {
  requireValue(process.platform === "win32" && process.arch === "x64", "Pack Lumora on Windows x64.");
  const { version, schema, prerelease } = versionInfo();
  verifyVersion(version);
  const { point, root } = trust();
  const minVersion = process.env.LUMORA_UPDATE_MIN_VERSION || null;
  requireValue(!minVersion || semver.test(minVersion), "Invalid LUMORA_UPDATE_MIN_VERSION.");

  const path = process.env.LUMORA_UPDATE_PRIVATE_KEY_FILE;
  const pem = path ? readFileSync(path) : process.env.LUMORA_UPDATE_PRIVATE_KEY;
  requireValue(pem, "Supply a signing key outside the repository.");
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new Error("Could not read the update signing key.");
  }
  requireValue(publicPoint(createPublicKey(key)).equals(point), "Signing key does not match the embedded public key.");
  const changelog = readFileSync(notes, "utf8").trim();
  requireValue(changelog && Buffer.byteLength(changelog) <= 30000, "Include a UTF-8 changelog of 1–30000 bytes.");
  const publishedAt = process.env.LUMORA_RELEASE_DATE || new Date().toISOString();
  requireValue(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(publishedAt)
    && Number.isFinite(Date.parse(publishedAt)), "Use a UTC RFC 3339 release date.");

  mkdirSync(directory, { recursive: true });
  const target = join(directory, "Lumora.exe");
  copyFileSync(exe, target, constants.COPYFILE_EXCL);
  const size = executable(target, version, process.env.LUMORA_RELEASE_REPOSITORY, point);
  const payload = Buffer.from(JSON.stringify({
    format: 1, appId, version, channel: prerelease ? "beta" : "stable", os: "windows", arch: "x86_64",
    publishedAt, ...urls(root, version), size, sha256: await sha256(target), changelog, minVersion, schema,
  }));
  const signature = sign("sha256", payload, { key, dsaEncoding: "ieee-p1363" });
  writeFileSync(join(directory, "latest.json"), JSON.stringify({
    payload: payload.toString("base64"), signature: signature.toString("base64"),
  }) + "\n", { flag: "wx" });
  writeFileSync(join(directory, "CHANGELOG.md"), changelog + "\n", { flag: "wx" });
  await verifyFiles(directory);
}

async function verifyFiles(directory) {
  const { root, key, point } = trust();
  const { payload, signature } = readJson(join(directory, "latest.json"));
  const bytes = Buffer.from(payload, "base64");
  requireValue(verify("sha256", bytes, { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64")),
    "Release manifest signature is invalid.");
  const manifest = JSON.parse(bytes);
  const { version, schema, prerelease } = versionInfo();
  const expected = urls(root, version);
  requireValue(manifest.format === 1 && manifest.appId === appId && manifest.version === version
    && manifest.channel === (prerelease ? "beta" : "stable") && manifest.schema === schema
    && manifest.os === "windows" && manifest.arch === "x86_64"
    && manifest.url === expected.url && manifest.releaseUrl === expected.releaseUrl, "Manifest does not match this release.");
  const exe = join(directory, "Lumora.exe");
  requireValue(executable(exe, version, process.env.LUMORA_RELEASE_REPOSITORY, point) === manifest.size
    && await sha256(exe) === manifest.sha256,
    "Release executable does not match the signed manifest.");
  console.log("Verified Lumora " + version + " for " + manifest.channel + ".");
}

async function main([command, ...args]) {
  if (command === "sync" && !args.length) {
    const { version } = versionInfo();
    const pkg = readJson("package.json");
    const lock = readJson("package-lock.json");
    pkg.version = lock.version = lock.packages[""].version = version;
    writeJson("package.json", pkg);
    writeJson("package-lock.json", lock);
    verifyVersion(version);
  } else if (command === "keygen" && args.length === 1) {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    writeFileSync(args[0], privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
    console.log(publicPoint(publicKey).toString("base64"));
  } else if (command === "pack" && args.length === 3) {
    await pack(...args);
  } else if (command === "verify" && args.length === 1) {
    await verifyFiles(...args);
  } else {
    throw new Error("Commands: sync | keygen <private-key-file> | pack <exe> <changelog.md> <output-dir> | verify <output-dir>");
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
