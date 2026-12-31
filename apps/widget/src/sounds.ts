/** The microphone and the loudspeaker of the page. The microphone is on from the start of a recording to its end, and at no other time. */
export interface Recording {
  /** Ends it, and gives the sound as a WAVE file in base64: one channel, 16 bits, 16 kHz. */
  finish(): string;
  /** Ends it and lets go of what was recorded. */
  drop(): void;
}
export interface Playing {
  stop(): void;
  /** When it came to its end, or was stopped. */
  readonly ended: Promise<void>;
}
export interface Sounds {
  /** Asks for the microphone. Rejects when there is none, or when the customer does not want it. */
  record(): Promise<Recording>;
  play(sound: string): Promise<Playing>;
}

const RATE = 16_000;

/** The same sound at 16 kHz: each new sample is the mean of the ones in its place. */
export function atSixteen(samples: Float32Array, rate: number): Int16Array {
  const step = rate / RATE;
  return Int16Array.from({ length: Math.floor(samples.length / step) }, (_none, index) => {
    const [from, to] = [Math.floor(index * step), Math.max(Math.floor(index * step) + 1, Math.floor((index + 1) * step))];
    let sum = 0;
    for (let at = from; at < to; at += 1) sum += samples[at] ?? 0;
    return Math.round(Math.max(-1, Math.min(1, sum / (to - from))) * 32_767);
  });
}

export function waveOf(samples: Int16Array): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const name = (at: number, text: string): void => [...text].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  name(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  name(8, 'WAVE');
  name(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  name(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true));
  return new Uint8Array(view.buffer);
}

export function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}

function recordingOf(window: Window & typeof globalThis, audioContext: AudioContext, stream: MediaStream, off: () => void): Recording {
  const [source, node, parts] = [audioContext.createMediaStreamSource(stream), new window.AudioWorkletNode(audioContext, 'ameen-recorder', { numberOfOutputs: 0 }), [] as Float32Array[]];
  node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => void parts.push(data);
  source.connect(node);
  const drop = (): void => {
    node.port.onmessage = null;
    source.disconnect();
    off();
  };
  return {
    drop,
    finish() {
      drop();
      const samples = new Float32Array(parts.reduce((sum, { length }) => sum + length, 0));
      let at = 0;
      for (const part of parts) {
        samples.set(part, at);
        at += part.length;
      }
      return toBase64(waveOf(atSixteen(samples, audioContext.sampleRate)));
    },
  };
}

/** `undefined` where the browser has no microphone to give, such as on a page that does not come over https. */
export function browserSounds(window: Window & typeof globalThis): Sounds | undefined {
  const { navigator } = window;
  if (!('mediaDevices' in navigator) || typeof window.AudioWorkletNode !== 'function') return undefined;
  let context: AudioContext | undefined;
  let loaded: Promise<void> | undefined;
  // Made by the first press: a browser lets a page make sounds only after one.
  const audio = async (): Promise<AudioContext> => {
    context ??= new window.AudioContext();
    if (context.state === 'suspended') await context.resume();
    return context;
  };
  return {
    async record() {
      const audioContext = await audio();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const off = (): void => stream.getTracks().forEach((track) => track.stop());
      try {
        await (loaded ??= audioContext.audioWorklet.addModule('/widget/recorder.js').catch((error: unknown) => {
          loaded = undefined;
          throw error;
        }));
        return recordingOf(window, audioContext, stream, off);
      } catch (error) {
        // Whatever fails once the microphone is on, it does not stay on without anybody being shown it.
        off();
        throw error;
      }
    },
    async play(sound) {
      const audioContext = await audio();
      const bytes = Uint8Array.from(atob(sound), (letter) => letter.charCodeAt(0));
      const source = audioContext.createBufferSource();
      source.buffer = await audioContext.decodeAudioData(bytes.buffer);
      source.connect(audioContext.destination);
      const ended = new Promise<void>((resolve) => void source.addEventListener('ended', () => resolve()));
      source.start();
      return { ended, stop: () => source.stop() };
    },
  };
}
