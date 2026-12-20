/**
 * Images attached to an agent message (pasted, picked or dropped): sent to
 * Claude as image content blocks, shown in the transcript as thumbnails.
 */

/** The kinds of image Claude takes. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** Claude's API takes images up to 5 MB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** At most this many images on one message. */
export const MAX_IMAGES = 10;

export interface Attachment {
  mediaType: string;
  /** The image's bytes, base64. */
  data: string;
  /** A small data: URL for the composer and the transcript (kept with the conversation). */
  thumb: string;
  name: string;
}

/** Why an image can't be attached, or null if it can. */
export function imageProblem(name: string, type: string, bytes: number): string | null {
  if (!IMAGE_TYPES.includes(type)) return `${name || "That file"} isn't a PNG, JPEG, GIF or WebP image.`;
  if (bytes > MAX_IMAGE_BYTES) return `${name || "The image"} is larger than 5 MB.`;
  return null;
}

/** A user message's content: plain text, or text and image blocks. */
export function userContent(text: string, images: Pick<Attachment, "mediaType" | "data">[]): string | object[] {
  if (!images.length) return text;
  const blocks: object[] = images.map((image) => ({
    type: "image",
    source: { type: "base64", media_type: image.mediaType, data: image.data },
  }));
  if (text) blocks.push({ type: "text", text });
  return blocks;
}

/** The base64 part of a data: URL. */
export const dataOf = (url: string) => url.slice(url.indexOf(",") + 1);
