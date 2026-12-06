import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VOICE_ID = "dJfVgqAMCJkqB4G0ODJE";
const MODEL_ID = "eleven_flash_v2_5";

function readElevenLabsKey() {
  const text = readFileSync(join(root, ".env.local"), "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq).trim() !== "ELEVENLABS_API_KEY") continue;
    const value = trimmed.slice(eq + 1).trim();
    if (!value) break;
    return value;
  }
  throw new Error("ELEVENLABS_API_KEY が .env.local にありません");
}

function failureMessage(status) {
  if (status === 401 || status === 403) return "ElevenLabs の APIキーを確認してください";
  if (status === 429) return "読み上げが混み合っています。少し待ってください";
  return "声の読み上げに失敗しました";
}

export async function synthesize(text) {
  const apiKey = readElevenLabsKey();
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(VOICE_ID)}?output_format=pcm_24000`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "audio/pcm",
    },
    body: JSON.stringify({
      text,
      model_id: MODEL_ID,
      language_code: "ja",
    }),
  });
  if (!response.ok) {
    console.error(`ElevenLabs TTS failed: ${response.status}`);
    throw new Error(failureMessage(response.status));
  }
  const audio = Buffer.from(await response.arrayBuffer());
  if (audio.length < 2) throw new Error("声のデータを受け取れませんでした");
  return audio;
}
