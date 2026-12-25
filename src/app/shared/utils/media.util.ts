const VIDEO_URL = /\.(?:mp4|webm|mov|m4v)(?:[?#]|$)/i;

export function isVideoUrl(url: string): boolean {
  return VIDEO_URL.test(url);
}
