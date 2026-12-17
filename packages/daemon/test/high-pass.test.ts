import { describe, expect, test } from "bun:test";
import { HighPassFilter } from "../src/high-pass";

const SR = 16000;

function sine(freq: number, seconds = 1, amplitude = 10000): Int16Array {
  const n = Math.floor(SR * seconds);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(amplitude * Math.sin((2 * Math.PI * freq * i) / SR));
  return out;
}

function rms(samples: Int16Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}

describe("HighPassFilter", () => {
  test("50Hz sinüs: çıkış RMS'i girişin %10'undan küçük", () => {
    const input = sine(50);
    const output = new HighPassFilter(180, SR).process(input);
    expect(rms(output)).toBeLessThan(rms(input) * 0.1);
  });

  test("1000Hz sinüs: çıkış RMS'i girişin %90'ından büyük", () => {
    const input = sine(1000);
    const output = new HighPassFilter(180, SR).process(input);
    expect(rms(output)).toBeGreaterThan(rms(input) * 0.9);
  });

  test("chunk'lara bölünmüş sinyal ile tek parça sinyal aynı sonucu verir", () => {
    const input = sine(100, 0.5);
    const whole = new HighPassFilter(180, SR).process(input);

    const filter = new HighPassFilter(180, SR);
    const chunked: number[] = [];
    for (let off = 0; off < input.length; off += 37) {
      const part = input.subarray(off, Math.min(off + 37, input.length));
      chunked.push(...filter.process(part));
    }

    expect(chunked).toEqual(Array.from(whole));
  });

  test("filtre kapalıyken (0Hz) sinyal aynen geçer", () => {
    const input = sine(50, 0.1);
    const output = new HighPassFilter(0, SR).process(input);
    expect(output).toEqual(input);
  });
});
