export function encodePCM(bytes: Uint8Array): string {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodePCM(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

export async function decodeAudioData(
  data: Uint8Array,
  ctx: AudioContext,
  sampleRate: number,
  numChannels: number,
): Promise<AudioBuffer> {
  const dataInt16 = new Int16Array(data.buffer);
  const frameCount = dataInt16.length / numChannels;
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);

  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) {
      channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
    }
  }
  return buffer;
}

/**
 * Resamples Float32Array from inputSampleRate to 16000Hz and converts to 16-bit PCM.
 * Optimized for USB-cabled mobile node stability with strict buffer alignment.
 */
export function createPCMBlob(data: Float32Array, inputSampleRate: number): { data: string; mimeType: string } {
  const targetSampleRate = 16000;
  const ratio = inputSampleRate / targetSampleRate;
  const newLength = Math.round(data.length / ratio);
  const result = new Int16Array(newLength);

  for (let i = 0; i < newLength; i++) {
    const offset = Math.round(i * ratio);
    const sample = Math.max(-1, Math.min(1, data[offset]));
    result[i] = sample < 0 ? sample * 32768 : sample * 32767;
  }

  return {
    // Explicit buffer slicing to ensure no trailing memory padding enters the stream
    data: encodePCM(new Uint8Array(result.buffer, 0, result.byteLength)),
    mimeType: 'audio/pcm;rate=16000',
  };
}