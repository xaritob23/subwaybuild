export type VideoFormat = 'mp4' | 'webm';

const formats: Record<VideoFormat, string[]> = {
  mp4: ['video/mp4;codecs=avc1.42E028', 'video/mp4;codecs=avc1', 'video/mp4'],
  webm: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
};

function supportedTypes(format: VideoFormat): string[] {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function' ||
    typeof HTMLCanvasElement === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') return [];
  return formats[format].filter((mime) => MediaRecorder.isTypeSupported(mime));
}

export function supportedVideoFormats(): VideoFormat[] {
  return (Object.keys(formats) as VideoFormat[]).filter((format) => supportedTypes(format).length > 0);
}

export interface VideoSession {
  frame: (time: number, force?: boolean) => void;
  stop: () => void;
  cancel: () => void;
}

type ExportResult = { file: Blob } | { error: string };

export function recordCanvas(source: HTMLCanvasElement, format: VideoFormat, onFinish: (result: ExportResult) => void): VideoSession {
  const types = supportedTypes(format);
  const formatName = format.toUpperCase();
  if (!types.length) throw new Error(`${formatName} recording is not supported in this browser.`);

  // Stable, even dimensions let H.264 keep encoding if the preview is resized.
  const output = document.createElement('canvas');
  const ratio = Math.min(1, 1920 / source.width, 1080 / source.height);
  output.width = Math.max(2, Math.floor(source.width * ratio / 2) * 2);
  output.height = Math.max(2, Math.floor(source.height * ratio / 2) * 2);
  const ctx = output.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not allocate the recording canvas.');
  const stream = output.captureStream(30);
  const release = () => stream.getTracks().forEach((track) => track.stop());

  for (const mimeType of types) {
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 });
      recorder.start(500);
    } catch {
      continue;
    }

    const chunks: Blob[] = [];
    let finished = false;
    let lastFrame = -Infinity;
    const finish = (result: ExportResult) => {
      if (finished) return;
      finished = true;
      release();
      onFinish(result);
    };
    recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
    recorder.onerror = () => finish({ error: `${formatName} recording failed. Try another format or a smaller window.` });
    recorder.onstop = () => {
      const type = chunks[0]?.type || recorder.mimeType || mimeType;
      if (!chunks.length || type.split(';')[0].trim().toLowerCase() !== `video/${format}`) {
        finish({ error: `The browser did not produce a ${formatName} video.` });
        return;
      }
      finish({ file: new Blob(chunks, { type }) });
    };

    return {
      frame(time, force) {
        if (recorder.state !== 'recording' || (!force && time - lastFrame < 30)) return;
        lastFrame = time;
        const scale = Math.min(output.width / source.width, output.height / source.height);
        const w = source.width * scale;
        const h = source.height * scale;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, output.width, output.height);
        ctx.drawImage(source, (output.width - w) / 2, (output.height - h) / 2, w, h);
      },
      stop() {
        if (recorder.state === 'recording') recorder.stop();
      },
      cancel() {
        if (finished) return;
        finished = true;
        if (recorder.state !== 'inactive') recorder.stop();
        release();
      },
    };
  }

  release();
  throw new Error(`Could not start ${formatName} recording. Try another format or a smaller window.`);
}