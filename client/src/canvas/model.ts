export * from '../../../shared/canvasModel';

export const canvasMediaPath = /^\/api\/media\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;

// The private media route serves the original (or redirects to the Worker).
// Keep generated videos on the existing authenticated playback route.
export const canvasVideoSource = (src: string) =>
  src.startsWith('data:') || src.startsWith('blob:') || canvasMediaPath.test(src)
    ? src : '/api/video/play?url=' + encodeURIComponent(src);

// Private originals have no extension. The server checks their actual audio
// MIME against the chosen model's requirements before generation.
export const possibleWav = (src: string) => canvasMediaPath.test(src)
  || /^data:audio\/(x-)?wav[;,]/i.test(src) || src.split('?')[0].toLowerCase().endsWith('.wav');
