import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const version = "1.5.0";
// Published SHA-256 values from the official Relate release assets.
const releases = {
  "darwin-x64": ["relate-darwin-amd64", "eb2df5b75b48c0983ac075242bdfa94f986bea63a621bf4ee9b24c65fc18e855"],
  "darwin-arm64": ["relate-darwin-arm64", "1f005bd8d1b7167446d6c95e4269905a331fa16197df86cb1476344fa1f03e5b"],
  "linux-x64": ["relate-linux-amd64", "fc4eec69a6bd1d6ece7a08fb058171d932aeee0ab4c53b6b8be194263a59dd1c"],
  "linux-arm64": ["relate-linux-arm64", "37a104fa1a8e0b2fe5cb92c6e9e3a44631c44afe2edf94f1765888d53493e9d9"],
  "win32-x64": ["relate-windows-amd64.exe", "0d4780e20e8cdc4513870bd1d21b9a828ee4a481e3e9f3848c5adaf5a0f2bc8a"],
};

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function setupRelate() {
  const platform = `${process.platform}-${process.arch}`;
  const asset = releases[platform];
  if (!asset) throw new Error(`Set RELATE_BIN to an installed Relate executable for ${platform}.`);
  const [name, checksum] = asset;
  const directory = fileURLToPath(new URL(`../.relate/${version}/`, import.meta.url));
  const binary = join(directory, name);
  const cached = await sha256(binary).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (cached === checksum) return binary;

  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, "download-"));
  const temporary = join(staging, name);
  try {
    console.log(`Downloading Relate ${version} for ${platform}…`);
    const url = `https://github.com/relatedb/relate/releases/download/v${version}/${name}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok || !response.body) throw new Error(`Relate download returned HTTP ${response.status}.`);
    await pipeline(response.body, createWriteStream(temporary, { flags: "wx", mode: 0o755 }));
    if (await sha256(temporary) !== checksum) throw new Error("Relate download failed SHA-256 verification.");
    await rename(temporary, binary);
    return binary;
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

try {
  if (!process.argv[3] && !process.env.RELATE_BIN) process.env.RELATE_BIN = await setupRelate();
  await import("../src/server.mjs");
} catch (error) {
  console.error(error.message);
  if (!process.env.RELATE_BIN && !process.argv[3]) {
    console.error("Retry with access to GitHub releases, or set RELATE_BIN to your installed Relate executable.");
  }
  process.exitCode = 1;
}
