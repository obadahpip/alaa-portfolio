// Prepares uploads in the browser: checks the video, reads its size, and makes the images the site needs.

// GitHub's upload API gets unreliable above roughly 50 MB, and sending a file this way makes it a third larger.
export const MAX_VIDEO_MB = 35;

const STRIP = { frames: 16, width: 96, height: 128 };

export class MediaError extends Error {}

const UNREADABLE = "This browser can't play that video. Export it as MP4 with the H.264 codec and choose it again.";

/** iPhones and some cameras save HEVC, which plays in Safari but not for many visitors. */
async function isHevc(file) {
  const edge = 4 * 1024 * 1024;
  const parts = [file.slice(0, edge), file.slice(Math.max(edge, file.size - edge))];
  const decoder = new TextDecoder("latin1");
  for (const part of parts) {
    if (/stsd[\s\S]{0,16}(hvc1|hev1)/.test(decoder.decode(await part.arrayBuffer()))) return true;
  }
  return false;
}

function once(target, good, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const finish = (action, value) => {
      clearTimeout(timer);
      target.removeEventListener(good, onGood);
      target.removeEventListener("error", onBad);
      action(value);
    };
    const onGood = () => finish(resolve);
    const onBad = () => finish(reject, new MediaError(UNREADABLE));
    const timer = setTimeout(onBad, timeout);
    target.addEventListener(good, onGood);
    target.addEventListener("error", onBad);
  });
}

async function seek(video, time) {
  const arrived = once(video, "seeked");
  video.currentTime = time;
  await arrived;
}

const toJpeg = (canvas, quality) =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new MediaError("The image couldn't be created. Try again."))), "image/jpeg", quality);
  });

function drawScaled(source, width, height, maxSide = 1280) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function openVideo(url) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const ready = once(video, "loadeddata");
  video.src = url;
  await ready;
  if (!video.videoWidth || !Number.isFinite(video.duration)) throw new MediaError(UNREADABLE);
  return video;
}

export async function prepareVideo(file, url) {
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
    const size = Math.ceil(file.size / 1024 / 1024);
    throw new MediaError(`That video is ${size} MB and the limit is ${MAX_VIDEO_MB} MB. Export a smaller version, or upload it to YouTube or Vimeo and add the link.`);
  }
  if (await isHevc(file)) throw new MediaError("That video uses HEVC, which many visitors can't play. Export it as MP4 with the H.264 codec and choose it again.");

  const video = await openVideo(url);
  const { videoWidth: width, videoHeight: height, duration } = video;

  const strip = document.createElement("canvas");
  strip.width = STRIP.width * STRIP.frames;
  strip.height = STRIP.height;
  const context = strip.getContext("2d");
  const scale = Math.max(STRIP.width / width, STRIP.height / height);
  const cropWidth = STRIP.width / scale;
  const cropHeight = STRIP.height / scale;
  for (let i = 0; i < STRIP.frames; i++) {
    await seek(video, (duration * (i + 0.5)) / STRIP.frames);
    context.drawImage(video, (width - cropWidth) / 2, (height - cropHeight) / 2, cropWidth, cropHeight, i * STRIP.width, 0, STRIP.width, STRIP.height);
  }
  await seek(video, duration * 0.25);
  const cover = await toJpeg(drawScaled(video, width, height), 0.85);
  return { width, height, duration: Math.round(duration * 100) / 100, cover, strip: await toJpeg(strip, 0.75) };
}

export async function coverFromVideo(url, time) {
  const video = await openVideo(url);
  await seek(video, Math.min(time, video.duration - 0.05));
  return toJpeg(drawScaled(video, video.videoWidth, video.videoHeight), 0.85);
}

export async function coverFromImage(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new MediaError("That image can't be opened. Choose a JPG or PNG.");
  }
  const { width, height } = bitmap;
  return { width, height, blob: await toJpeg(drawScaled(bitmap, width, height), 0.85) };
}
