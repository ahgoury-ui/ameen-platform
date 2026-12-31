/** Runs beside the page, where the browser gives the sound of the microphone, and hands it on as it comes. It is loaded only while somebody speaks. */
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

{
  class Recorder extends AudioWorkletProcessor {
    process([input]: readonly (readonly Float32Array[])[]): boolean {
      const samples = input?.[0];
      if (samples && samples.length > 0) this.port.postMessage(samples.slice());
      return true;
    }
  }
  registerProcessor('ameen-recorder', Recorder);
}
