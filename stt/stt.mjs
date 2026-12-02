// 本地离线语音识别（SenseVoice int8 + sherpa-onnx）。
// 完全本地运行，不依赖浏览器、不依赖网络、不消耗 token。
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const MODELS_DIR = path.join(__dirname, 'models');

let recognizer = null;

export function isReady() {
  return fs.existsSync(path.join(MODELS_DIR, '.ready'))
    && fs.existsSync(path.join(MODELS_DIR, 'model.int8.onnx'))
    && fs.existsSync(path.join(MODELS_DIR, 'tokens.txt'));
}

function getRecognizer() {
  if (!recognizer) {
    if (!isReady()) throw new Error('STT_MODEL_MISSING');
    const sherpa = require('sherpa-onnx-node');
    recognizer = new sherpa.OfflineRecognizer({
      modelConfig: {
        senseVoice: {
          model: path.join(MODELS_DIR, 'model.int8.onnx'),
          language: 'en',
          useInverseTextNormalization: 1,
        },
        tokens: path.join(MODELS_DIR, 'tokens.txt'),
        numThreads: 2,
        provider: 'cpu',
      },
    });
  }
  return recognizer;
}

/** 解析 WAV（支持 8/16/32 位、单/双声道、任意采样率），重采样为 16kHz 单声道 Float32。 */
function parseWav(buf) {
  if (!buf || buf.length < 44) throw new Error('WAV 数据太短');
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('不是有效的 WAV 文件');
  }
  let fmt = null;
  let dataOff = -1;
  let dataLen = 0;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(off + 8),
        channels: buf.readUInt16LE(off + 10),
        sampleRate: buf.readUInt32LE(off + 12),
        bitsPerSample: buf.readUInt16LE(off + 22),
      };
    } else if (id === 'data') {
      dataOff = off + 8;
      dataLen = Math.min(size, buf.length - dataOff);
      break;
    }
    off += 8 + size + (size & 1);
  }
  if (!fmt || dataOff < 0) throw new Error('WAV 缺少 fmt/data 块');
  if (fmt.format !== 1) throw new Error('仅支持 PCM WAV');

  const { channels, sampleRate, bitsPerSample } = fmt;
  let samples;
  if (bitsPerSample === 16) {
    const n = Math.floor(dataLen / 2);
    samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(dataOff + i * 2) / 32768;
  } else if (bitsPerSample === 8) {
    samples = new Float32Array(dataLen);
    for (let i = 0; i < dataLen; i++) samples[i] = (buf[dataOff + i] - 128) / 128;
  } else if (bitsPerSample === 32) {
    const n = Math.floor(dataLen / 4);
    samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = buf.readFloatLE(dataOff + i * 4);
  } else {
    throw new Error('不支持的位深: ' + bitsPerSample);
  }

  if (channels === 2) {
    const mono = new Float32Array(Math.floor(samples.length / 2));
    for (let i = 0; i < mono.length; i++) mono[i] = (samples[i * 2] + samples[i * 2 + 1]) / 2;
    samples = mono;
  } else if (channels !== 1) {
    throw new Error('不支持的声道数: ' + channels);
  }

  if (sampleRate !== 16000) {
    const ratio = 16000 / sampleRate;
    const outLen = Math.max(1, Math.round(samples.length * ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i / ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(i0 + 1, samples.length - 1);
      const t = pos - i0;
      out[i] = samples[i0] * (1 - t) + samples[i1] * t;
    }
    samples = out;
  }
  return samples;
}

/** 去掉 SenseVoice 输出的 <|...|> 标签并规整空白。 */
function cleanText(t) {
  return String(t)
    .replace(/<\|[^|]*\|>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 识别一段 WAV（Buffer）→ 文本。CPU 推理，异步不阻塞。 */
export async function transcribeWav(buf) {
  const rec = getRecognizer();
  const samples = parseWav(buf);
  if (samples.length < 1600) return ''; // 不足 0.1 秒视为空
  // 能量门限：整体 RMS 过低视为静音，直接返回空（避免模型幻觉输出）
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  if (rms < 0.004) return '';
  const stream = rec.createStream();
  stream.acceptWaveform({ samples, sampleRate: 16000 });
  const result = await rec.decodeAsync(stream);
  return cleanText(result && result.text ? result.text : '');
}
