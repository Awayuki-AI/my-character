import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "images"), { recursive: true });
await mkdir(join(dist, "demo"), { recursive: true });

await cp(join(root, "slides-kiririn.html"), join(dist, "index.html"));
await cp(join(root, "slides-kiririn.html"), join(dist, "slides-kiririn.html"));

for (const name of ["character.png", "normal.png", "smile.png", "think.png"]) {
  await cp(join(root, "images", name), join(dist, "images", name));
}

await cp(
  join(root, "public", "demo", "kiririn-demo.mp4"),
  join(dist, "demo", "kiririn-demo.mp4"),
);

await writeFile(
  join(dist, "vercel.json"),
  JSON.stringify({ framework: null }, null, 2) + "\n",
);
