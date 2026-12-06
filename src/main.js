import { GoogleGenAI } from "@google/genai";

const POSES = ["normal", "smile", "think"];
const MOUTH = {
  closed: "",
  half: "-half",
  open: "-open",
};

const app = document.querySelector("#app");
app.innerHTML = `
  <main class="shell">
    <header class="top">
      <div class="who">
        <h1>キリリン先生</h1>
        <p class="status" id="status">まだ静かです</p>
      </div>
      <button class="talk" id="talk" type="button">話しはじめる</button>
    </header>
    <section class="stage">
      <div class="character">
        <img id="portrait" alt="キリリン先生" src="/images/normal.png" />
      </div>
      <div class="chat" id="chat" aria-live="polite">
        <p class="empty" id="empty">マイクに話しかけると、ここに言葉が並びます。</p>
      </div>
    </section>
  </main>
`;

const statusEl = document.querySelector("#status");
const talkButton = document.querySelector("#talk");
const portrait = document.querySelector("#portrait");
const chat = document.querySelector("#chat");

for (const pose of POSES) {
  for (const suffix of Object.values(MOUTH)) {
    const img = new Image();
    img.src = `/images/${pose}${suffix}.png`;
  }
}

const player = createPlayer();
let session = null;
let mic = null;
let pose = "normal";
let mouth = "closed";
let messages = [];
let userDraft = null;
let characterDraft = null;
let spokenCount = 0;
let phase = "idle";
let speakEpoch = 0;
let speakChain = Promise.resolve();
let pendingSpeech = 0;
let speakAbort = new AbortController();

talkButton.addEventListener("click", () => {
  if (phase === "live" || phase === "connecting") {
    stopConversation();
    return;
  }
  startConversation();
});

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", isError);
}

function setPose(next) {
  if (!POSES.includes(next) || next === pose) return;
  pose = next;
  paintPortrait();
}

function setMouth(next) {
  if (next === mouth) return;
  mouth = next;
  paintPortrait();
}

function paintPortrait() {
  const src = `/images/${pose}${MOUTH[mouth]}.png`;
  if (portrait.getAttribute("src") !== src) portrait.src = src;
}

function renderChat() {
  const empty = chat.querySelector("#empty");
  const visible = messages.filter((message) => message.text.trim());
  if (!visible.length) {
    if (!empty) {
      chat.innerHTML = `<p class="empty" id="empty">マイクに話しかけると、ここに言葉が並びます。</p>`;
    }
    return;
  }
  if (empty) empty.remove();

  const existing = [...chat.querySelectorAll(".line")];
  visible.forEach((message, index) => {
    let line = existing[index];
    if (!line || line.dataset.role !== message.role) {
      line = document.createElement("div");
      line.className = `line ${message.role}`;
      line.dataset.role = message.role;
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      line.append(bubble);
      if (existing[index]) chat.replaceChild(line, existing[index]);
      else chat.append(line);
    }
    line.querySelector(".bubble").textContent = message.text;
  });
  for (const extra of existing.slice(visible.length)) extra.remove();
  chat.scrollTop = chat.scrollHeight;
}

function mergeText(current, chunk) {
  if (!chunk) return current;
  if (!current) return chunk;
  if (chunk.startsWith(current)) return chunk;
  if (current.endsWith(chunk)) return current;
  return current + chunk;
}

function ensureUserDraft() {
  if (userDraft) return userDraft;
  userDraft = { role: "user", text: "", finalText: "" };
  messages.push(userDraft);
  return userDraft;
}

function closeUserDraft() {
  if (!userDraft) return;
  if (!userDraft.text.trim()) {
    messages = messages.filter((message) => message !== userDraft);
  }
  userDraft = null;
}

function onUserFinal(text) {
  const draft = ensureUserDraft();
  draft.finalText = mergeText(draft.finalText, text);
  draft.text = draft.finalText;
  renderChat();
}

function onUserInterim(text) {
  const draft = ensureUserDraft();
  draft.text = text.startsWith(draft.finalText) ? text : draft.finalText + text;
  renderChat();
}

function onCharacterText(text) {
  closeUserDraft();
  if (!characterDraft) {
    characterDraft = { role: "character", text: "" };
    messages.push(characterDraft);
    spokenCount = 0;
  }
  characterDraft.text = mergeText(characterDraft.text, text);
  renderChat();
  queueUnspoken(false);
}

function finishTurn({ speakRest = true } = {}) {
  if (speakRest) queueUnspoken(true);
  closeUserDraft();
  characterDraft = null;
  spokenCount = 0;
  renderChat();
}

function queueUnspoken(force) {
  if (!characterDraft) return;
  const unspoken = characterDraft.text.slice(spokenCount);
  if (!unspoken) return;
  if (force) {
    const text = unspoken.trim();
    spokenCount = characterDraft.text.length;
    if (isSpeakable(text)) queueSpeak(text);
    return;
  }
  let rest = unspoken;
  while (true) {
    const match = rest.match(/[。！？!?\n…]/);
    if (!match) break;
    const end = match.index + match[0].length;
    const sentence = rest.slice(0, end).trim();
    rest = rest.slice(end);
    if (isSpeakable(sentence)) queueSpeak(sentence);
  }
  spokenCount += unspoken.length - rest.length;
}

function isSpeakable(text) {
  return /[0-9A-Za-z\u3040-\u30ff\u4e00-\u9fff]/.test(text);
}

function queueSpeak(text) {
  const epoch = speakEpoch;
  const signal = speakAbort.signal;
  pendingSpeech += 1;
  speakChain = speakChain
    .then(() => speakSentence(text, epoch, signal))
    .catch((error) => {
      if (epoch !== speakEpoch || error?.name === "AbortError") return;
      console.error(error);
      setStatus(error?.message || "読み上げに失敗しました", true);
    })
    .finally(() => {
      if (epoch === speakEpoch) pendingSpeech = Math.max(0, pendingSpeech - 1);
    });
}

async function speakSentence(text, epoch, signal) {
  if (epoch !== speakEpoch) return;
  const response = await fetch("/api/speak", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    signal,
  });
  if (epoch !== speakEpoch) return;
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "読み上げに失敗しました");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (epoch !== speakEpoch) return;
  player.enqueue(bytes);
}

function cancelSpeech() {
  speakEpoch += 1;
  pendingSpeech = 0;
  speakAbort.abort();
  speakAbort = new AbortController();
  speakChain = Promise.resolve();
  player.stop();
  setMouth("closed");
}

async function startConversation() {
  phase = "connecting";
  talkButton.disabled = true;
  talkButton.textContent = "つないでいます";
  setStatus("マイクと声の準備をしています");
  messages = [];
  userDraft = null;
  characterDraft = null;
  spokenCount = 0;
  cancelSpeech();
  pose = "normal";
  mouth = "closed";
  paintPortrait();
  renderChat();

  try {
    await player.resume();
    mic = openMic();
    await mic.start();
    const response = await fetch("/api/session", { method: "POST" });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "一時トークンを取得できませんでした");
    }

    const ai = new GoogleGenAI({
      apiKey: payload.token,
      httpOptions: { apiVersion: "v1beta" },
    });

    session = await ai.live.connect({
      model: payload.model,
      config: payload.config,
      callbacks: {
        onmessage: (message) => handleMessage(message),
        onerror: (error) => {
          setStatus(error?.message || "会話が途切れました", true);
        },
        onclose: () => {
          if (phase === "live") {
            setStatus("接続が切れました。もう一度話しはじめられます");
            stopConversation({ keepStatus: true });
          }
        },
      },
    });

    mic.onchunk = (base64) => {
      if (phase !== "live" || !session || player.isBusy() || pendingSpeech > 0) return;
      session.sendRealtimeInput({
        audio: { data: base64, mimeType: "audio/pcm;rate=16000" },
      });
    };
    phase = "live";
    talkButton.disabled = false;
    talkButton.textContent = "おわる";
    talkButton.classList.add("live");
    setStatus("話しかけてください");
  } catch (error) {
    console.error(error);
    setStatus(error?.message || "はじめられませんでした", true);
    stopConversation({ keepStatus: true });
  }
}

function handleMessage(message) {
  const content = message.serverContent;
  if (content?.interrupted) {
    cancelSpeech();
    finishTurn({ speakRest: false });
  }

  const calls = message.toolCall?.functionCalls;
  if (calls?.length && session) {
    const functionResponses = calls.map((call) => ({
      id: call.id,
      name: call.name,
      response: { result: applyTool(call) },
    }));
    try {
      session.sendToolResponse({ functionResponses });
    } catch (error) {
      console.error(error);
    }
  }

  if (content?.inputTranscription?.text) onUserFinal(content.inputTranscription.text);
  if (content?.interimInputTranscription?.text) {
    onUserInterim(content.interimInputTranscription.text);
  }
  if (content?.outputTranscription?.text && !content.interrupted) {
    onCharacterText(content.outputTranscription.text);
  }

  if (content?.turnComplete && !content.interrupted) finishTurn();
  paintFromPlayer();
}

function applyTool(call) {
  if (call.name !== "set_pose") return "未対応のツールです";
  let args = call.args ?? {};
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return "ポーズを読めませんでした";
    }
  }
  const next = args.pose;
  if (!POSES.includes(next)) return "使えないポーズです";
  setPose(next);
  return `${next} に切り替えました`;
}

function stopConversation({ keepStatus = false } = {}) {
  phase = "idle";
  mic?.stop();
  mic = null;
  try {
    session?.close();
  } catch {
    /* already closed */
  }
  session = null;
  cancelSpeech();
  setMouth("closed");
  talkButton.disabled = false;
  talkButton.textContent = "話しはじめる";
  talkButton.classList.remove("live");
  if (!keepStatus) setStatus("まだ静かです");
}

let shownSpeaking = false;

function paintFromPlayer() {
  const speaking = player.isBusy() || pendingSpeech > 0;
  if (player.isBusy()) setMouth(player.mouthAt(player.now()));
  else setMouth("closed");
  if (phase !== "live") {
    shownSpeaking = false;
    return;
  }
  if (speaking) {
    shownSpeaking = true;
    setStatus("キリリン先生が話しています");
    return;
  }
  if (shownSpeaking) {
    shownSpeaking = false;
    if (!statusEl.classList.contains("error")) setStatus("話しかけてください");
  }
}

function createPlayer() {
  const context = new AudioContext();
  const output = context.createGain();
  output.connect(context.destination);
  let nextTime = 0;
  let quietAt = 0;
  const sources = new Set();
  const mouthMarks = [];
  const startBuffer = 0.08;
  const leadSeconds = 0.08;

  function enqueue(data) {
    const bytes = toBytes(data);
    if (!bytes || bytes.length < 2) return;
    const sampleCount = Math.floor(bytes.length / 2);
    const leadSamples = Math.round(24000 * leadSeconds);
    const floats = new Float32Array(leadSamples + sampleCount);
    const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    for (let i = 0; i < sampleCount; i++) floats[leadSamples + i] = view.getInt16(i * 2, true) / 32768;

    const buffer = context.createBuffer(1, floats.length, 24000);
    buffer.copyToChannel(floats, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(output);

    if (context.state === "suspended") void context.resume();
    const now = context.currentTime;
    const start = nextTime > now ? nextTime : now + startBuffer;
    source.start(start);
    nextTime = start + buffer.duration;
    quietAt = nextTime + 0.35;
    sources.add(source);
    source.onended = () => sources.delete(source);

    const windowSamples = Math.round(24000 * 0.07);
    const levels = [];
    for (let offset = 0; offset < floats.length; offset += windowSamples) {
      const end = Math.min(floats.length, offset + windowSamples);
      let sum = 0;
      for (let i = offset; i < end; i++) sum += floats[i] * floats[i];
      levels.push(Math.sqrt(sum / (end - offset)));
    }
    const voiced = levels.filter((level) => level >= 0.04).sort((a, b) => a - b);
    const openCut = voiced.length
      ? voiced[Math.min(voiced.length - 1, Math.floor(voiced.length * 0.6))]
      : 1;
    levels.forEach((level, index) => {
      mouthMarks.push({
        time: start + (index * windowSamples) / 24000,
        mouth: level < 0.04 ? "closed" : level < openCut ? "half" : "open",
      });
    });
  }

  function stop() {
    for (const source of sources) {
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
    }
    sources.clear();
    mouthMarks.length = 0;
    nextTime = 0;
    quietAt = context.currentTime;
  }

  return {
    resume: () => (context.state === "suspended" ? context.resume() : Promise.resolve()),
    enqueue,
    stop,
    now: () => context.currentTime,
    isBusy: () => context.currentTime < quietAt,
    mouthAt(time) {
      let mouthNow = "closed";
      for (let i = mouthMarks.length - 1; i >= 0; i--) {
        if (mouthMarks[i].time <= time) {
          mouthNow = mouthMarks[i].mouth;
          break;
        }
      }
      if (mouthMarks.length > 80) {
        const cutoff = time - 1;
        while (mouthMarks.length && mouthMarks[0].time < cutoff) mouthMarks.shift();
      }
      return mouthNow;
    },
  };
}

function openMic() {
  let audioContext;
  let processor;
  let stream;
  let running = false;

  return {
    onchunk: () => {},
    async start() {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      audioContext = new AudioContext();
      if (audioContext.state === "suspended") await audioContext.resume();
      const source = audioContext.createMediaStreamSource(stream);
      processor = audioContext.createScriptProcessor(2048, 1, 1);
      const silent = audioContext.createGain();
      silent.gain.value = 0;
      processor.onaudioprocess = (event) => {
        if (!running) return;
        const input = event.inputBuffer.getChannelData(0);
        const samples = resampleTo16k(input, audioContext.sampleRate);
        this.onchunk(pcm16Base64(samples));
      };
      source.connect(processor);
      processor.connect(silent);
      silent.connect(audioContext.destination);
      running = true;
    },
    stop() {
      running = false;
      processor?.disconnect();
      if (audioContext && audioContext.state !== "closed") audioContext.close();
      stream?.getTracks().forEach((track) => track.stop());
    },
  };
}

function resampleTo16k(input, inputRate) {
  const outputRate = 16000;
  if (inputRate === outputRate) return input;
  const ratio = inputRate / outputRate;
  const outLength = Math.floor(input.length / ratio);
  const output = new Float32Array(outLength);
  if (Number.isInteger(ratio)) {
    for (let i = 0; i < outLength; i++) {
      let sum = 0;
      const start = i * ratio;
      for (let j = 0; j < ratio; j++) sum += input[start + j] || 0;
      output[i] = sum / ratio;
    }
    return output;
  }
  for (let i = 0; i < outLength; i++) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, input.length - 1);
    const mix = position - left;
    output[i] = input[left] * (1 - mix) + input[right] * mix;
  }
  return output;
}

function pcm16Base64(samples) {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === "string") {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  return null;
}

requestAnimationFrame(function frame() {
  paintFromPlayer();
  requestAnimationFrame(frame);
});
