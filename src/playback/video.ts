export type VideoFormat = 'mp4' | 'webm';
export type VideoQuality = '1080p' | '720p' | '480p';

export const VIDEO_QUALITY_SIZES: Record<VideoQuality, { w: number; h: number }> = {
  '1080p': { w: 1920, h: 1080 },
  '720p': { w: 1280, h: 720 },
  '480p': { w: 854, h: 480 },
};

export interface VideoOptions {
  format: VideoFormat;
  quality: VideoQuality;
  fps: 30 | 60;
  bitrateKbps: number;
  /** optional audio track mixed into the recording */
  audioStream?: MediaStream | null;
}

const FORMATS: Record<VideoFormat, string[]> = {
  mp4: ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4'],
  webm: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
};

/**
 * Mime candidates that can mux an audio track together with video.
 * NOTE: video-codec-only / bare mimes must NOT be used when the stream carries audio —
 * some browsers accept them but silently drop the sound.
 */
const FORMATS_WITH_AUDIO: Record<VideoFormat, string[]> = {
  mp4: [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.4D401F,mp4a.40.2',
    'video/mp4;codecs=avc1.64001F,mp4a.40.2',
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4;codecs=h264,aac',
    'video/mp4;codecs=avc1.42E01E,opus',
    'video/mp4;codecs=avc1,opus',
  ],
  webm: [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8,vorbis',
    'video/webm;codecs=vp9,vorbis',
  ],
};

function recorderCapable(): boolean {
  return typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function' &&
    typeof HTMLCanvasElement !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
}

function isMimeSupported(mime: string): boolean {
  if (!recorderCapable()) return false;
  try { return MediaRecorder.isTypeSupported(mime); } catch { return false; }
}

function supportedTypes(format: VideoFormat): string[] {
  if (!recorderCapable()) return [];
  return FORMATS[format].filter((mime) => isMimeSupported(mime));
}

function supportedAudioTypes(format: VideoFormat): string[] {
  if (!recorderCapable()) return [];
  return FORMATS_WITH_AUDIO[format].filter((mime) => isMimeSupported(mime));
}

export function supportedVideoFormats(): VideoFormat[] {
  return (Object.keys(FORMATS) as VideoFormat[]).filter((format) => supportedTypes(format).length > 0);
}

export interface VideoSession {
  frame: (time: number, force?: boolean) => void;
  stop: () => void;
  cancel: () => void;
  size: () => { w: number; h: number };
  /** Actual container format used (may differ from requested if a fallback was needed). */
  format: VideoFormat;
  /** Whether an audio track was actually attached. */
  hasAudio: boolean;
}

type ExportResult = { file: Blob } | { error: string };

/**
 * Records a canvas into an MP4/WebM file, rendering into a stable off-screen canvas of the
 * chosen resolution (so the video keeps its size even if the preview window is resized).
 */
export function recordCanvas(source: HTMLCanvasElement, opts: VideoOptions, onFinish: (r: ExportResult) => void): VideoSession {
  const { format, quality, fps, bitrateKbps, audioStream } = opts;
  const liveAudioTracks = audioStream ? audioStream.getAudioTracks().filter((t) => t.readyState === 'live') : [];
  const hasAudio = liveAudioTracks.length > 0;

  type Attempt = { fmt: VideoFormat; mime: string; withAudio: boolean };
  const attempts: Attempt[] = [];
  const other: VideoFormat = format === 'mp4' ? 'webm' : 'mp4';

  if (hasAudio) {
    // Prefer the requested format with sound, then the other format with sound.
    // Avoid silent "fallback to video-only of the same format" when sound was requested.
    supportedAudioTypes(format).forEach((mime) => attempts.push({ fmt: format, mime, withAudio: true }));
    supportedAudioTypes(other).forEach((mime) => attempts.push({ fmt: other, mime, withAudio: true }));
    // Absolute last resort: video-only (keeps the recording working, but without sound).
    supportedTypes(format).forEach((mime) => attempts.push({ fmt: format, mime, withAudio: false }));
    supportedTypes(other).forEach((mime) => attempts.push({ fmt: other, mime, withAudio: false }));
  } else {
    supportedTypes(format).forEach((mime) => attempts.push({ fmt: format, mime, withAudio: false }));
    supportedTypes(other).forEach((mime) => attempts.push({ fmt: other, mime, withAudio: false }));
  }

  // De-duplicate mimes while preserving order.
  const seen = new Set<string>();
  const uniq = attempts.filter((a) => {
    const key = `${a.mime}::${a.withAudio}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (!uniq.length) {
    if (!recorderCapable() || !supportedTypes(format).length) throw new Error(`${format.toUpperCase()} recording is not supported in this browser.`);
    throw new Error(`${format.toUpperCase()} recording is not supported in this browser. Try the other format.`);
  }

  const target = VIDEO_QUALITY_SIZES[quality];
  // Keep the preview's aspect ratio inside the target frame (letterbox if needed).
  const aspect = source.width / Math.max(1, source.height);
  let outW = target.w;
  let outH = target.h;
  if (aspect < target.w / target.h) {
    outW = Math.floor((target.h * aspect) / 2) * 2;
  } else {
    outH = Math.floor((target.w / aspect) / 2) * 2;
  }
  const output = document.createElement('canvas');
  output.width = Math.max(2, outW);
  output.height = Math.max(2, outH);
  const ctx = output.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not allocate the recording canvas.');
  const frameMs = Math.round(1000 / fps);

  for (const attempt of uniq) {
    const { fmt, mime: mimeType, withAudio } = attempt;
    const stream = output.captureStream(fps);
    const attachedAudio = withAudio ? liveAudioTracks : [];
    attachedAudio.forEach((t) => stream.addTrack(t));
    const release = () => {
      // Stop only the tracks we created/owned via the canvas stream; don't stop the shared audio tracks.
      stream.getVideoTracks().forEach((track) => track.stop());
      // Remove audio tracks from the recording stream without stopping the original audio source.
      stream.getAudioTracks().forEach((track) => { stream.removeTrack(track); });
    };

    let recorder: MediaRecorder;
    try {
      const recOpts: MediaRecorderOptions = { mimeType, videoBitsPerSecond: bitrateKbps * 1000 };
      if (attachedAudio.length > 0) recOpts.audioBitsPerSecond = 128_000;
      recorder = new MediaRecorder(stream, recOpts);
      recorder.start(500);
    } catch {
      release();
      continue;
    }

    const chunks: Blob[] = [];
    let finished = false;
    let lastFrame = -Infinity;
    const name = fmt.toUpperCase();
    const finish = (result: ExportResult) => {
      if (finished) return;
      finished = true;
      release();
      onFinish(result);
    };
    recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
    recorder.onerror = () => finish({ error: `${name} recording failed. Try another format or a smaller window.` });
    recorder.onstop = () => {
      const type = chunks[0]?.type || recorder.mimeType || mimeType;
      if (!chunks.length || type.split(';')[0].trim().toLowerCase() !== `video/${fmt}`) {
        finish({ error: `The browser did not produce a ${name} video.` });
        return;
      }
      finish({ file: new Blob(chunks, { type }) });
    };
    return {
      frame(time, force) {
        if (recorder.state !== 'recording' || (!force && time - lastFrame < frameMs)) return;
        lastFrame = time;
        // source is the DPR-scaled backing store; draw it scaled to the output size
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, output.width, output.height);
        ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, output.width, output.height);
      },
      /** resolution actually used for the file */
      size: () => ({ w: output.width, h: output.height }),
      format: fmt,
      hasAudio: attachedAudio.length > 0,
      stop() { if (recorder.state === 'recording') recorder.stop(); },
      cancel() {
        if (finished) return;
        finished = true;
        if (recorder.state !== 'inactive') recorder.stop();
        release();
      },
    };
  }

  throw new Error(`Could not start ${format.toUpperCase()} recording. Try another format or a smaller window.`);
}
