import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const kuromoji = require("kuromoji");
const dicPath = join(dirname(require.resolve("kuromoji")), "..", "dict");

let tokenizerPromise;

function tokenizer() {
  tokenizerPromise ??= new Promise((resolve, reject) => {
    kuromoji.builder({ dicPath }).build((error, built) => {
      if (error) reject(error);
      else resolve(built);
    });
  });
  return tokenizerPromise;
}

function kataToHira(value) {
  return value.replace(/[\u30a1-\u30f6]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0x60),
  );
}

const longVowel = new Map();
for (const [vowel, kanas] of [
  ["あ", "あかさたなはまやらわぁゃ"],
  ["い", "いきしちにひみりぃ"],
  ["う", "うくすつぬふむゆるぅゅ"],
  ["い", "えけせてねへめれぇ"],
  ["う", "おこそとのほもよろをぉょ"],
]) {
  for (const kana of kanas) longVowel.set(kana, vowel);
}

function spellLongVowels(value) {
  return value.replace(/([ぁ-ん])ー/g, (match, kana) => {
    const vowel = longVowel.get(kana);
    return vowel ? kana + vowel : match;
  });
}

export async function toHiragana(text) {
  const tokens = (await tokenizer()).tokenize(text);
  return tokens
    .map((token) => {
      const spoken = token.pronunciation || token.reading;
      const source = spoken && spoken !== "*" ? spoken : token.surface_form;
      const hiragana = kataToHira(source);
      return token.surface_form.includes("ー") ? hiragana : spellLongVowels(hiragana);
    })
    .join("")
    .replaceAll("を", "お");
}
