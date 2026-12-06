import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, Type } from "@google/genai";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export const MODEL = "gemini-4-live";

export const POSES = ["normal", "smile", "think"];

const TOOL_INSTRUCTION = `
# 画面のポーズ
返事をするたびに、声を出す前に set_pose を必ず1回だけ呼ぶ。
pose は上の「ポーズ」から、その返事の内容に合うものを1つ選ぶ。
normal は聞いているときとふつうに話すとき、smile はほめるときとうれしいとき、think は考えているとき。
ツールの名前やポーズ名は口に出さない。呼んだあとは、結果を待ってから、いつもどおり短く話す。
`.trim();

function loadEnvFile(path) {
  const env = {};
  const text = readFileSync(path, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return env;
}

export function readApiKey() {
  const env = loadEnvFile(join(root, ".env.local"));
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY が .env.local にありません");
  }
  return apiKey;
}

export function readSystemInstruction() {
  const character = readFileSync(join(root, "character.md"), "utf8").trim();
  return `${character}\n\n${TOOL_INSTRUCTION}`;
}

export function liveConfig(systemInstruction) {
  return {
    responseModalities: ["AUDIO"],
    systemInstruction,
    inputAudioTranscription: { languageCodes: ["ja-JP"] },
    outputAudioTranscription: { languageCodes: ["ja-JP"] },
    speechConfig: {
      languageCode: "ja-JP",
      voiceConfig: {
        prebuiltVoiceConfig: { voiceName: "Kore" },
      },
    },
    tools: [
      {
        functionDeclarations: [
          {
            name: "set_pose",
            behavior: "BLOCKING",
            description:
              "返事のたびに、話す直前に必ず1回呼ぶ。これから話す内容に合うポーズを1つ指定する。",
            parameters: {
              type: Type.OBJECT,
              properties: {
                pose: {
                  type: Type.STRING,
                  enum: POSES,
                  description:
                    "normal（ふつう）、smile（ほめる・うれしい）、think（考えている）",
                },
              },
              required: ["pose"],
            },
          },
        ],
      },
    ],
  };
}

export async function createEphemeralToken() {
  const systemInstruction = readSystemInstruction();
  const config = liveConfig(systemInstruction);
  const ai = new GoogleGenAI({
    apiKey: readApiKey(),
    httpOptions: { apiVersion: "v1beta" },
  });
  const now = Date.now();
  const token = await ai.authTokens.create({
    config: {
      uses: 1,
      expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
      newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
      liveConnectConstraints: {
        model: MODEL,
        config,
      },
    },
  });
  if (!token?.name) {
    throw new Error("一時トークンを取得できませんでした");
  }
  return { token: token.name, model: MODEL, config };
}
