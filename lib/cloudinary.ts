import { Image as RNImage, Platform } from 'react-native';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import type { ImagePickerAsset } from 'expo-image-picker';

import type {
  CloudinaryUploadResult,
  MediaType,
  PickedAttachment,
  UploadProgressCallback,
} from './types';

// These EXPO_PUBLIC_* values are inlined by Expo at build time.
const CLOUDINARY_CLOUD_NAME = process.env.EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME ?? '';
const CLOUDINARY_UPLOAD_PRESET = process.env.EXPO_PUBLIC_CLOUDINARY_UPLOAD_PRESET ?? '';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_VIDEO_DURATION_MS = 60_000; // 60 seconds
export const MAX_IMAGE_WIDTH = 1080;
export const IMAGE_JPEG_QUALITY = 0.7;

const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
};

function extensionOf(uri: string): string {
  try {
    const clean = uri.split(/[?#]/)[0];
    const segment = clean.substring(clean.lastIndexOf('/') + 1);
    const dotIndex = segment.lastIndexOf('.');
    if (dotIndex <= 0) return '';
    const extension = segment.slice(dotIndex + 1).toLowerCase();
    return /^[a-z0-9]{2,5}$/.test(extension) ? extension : '';
  } catch {
    return '';
  }
}

function mimeTypeForVideo(uri: string, fallback?: string | null): string {
  if (fallback && fallback.startsWith('video/')) return fallback;
  const extension = extensionOf(uri);
  return VIDEO_MIME_BY_EXTENSION[extension] ?? 'video/mp4';
}

function getLocalFileSize(uri: string): number | null {
  if (Platform.OS === 'web') return null;
  try {
    const file = new File(uri);
    return file.exists ? file.size : null;
  } catch {
    return null;
  }
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Converts an expo-image-picker asset into our attachment shape. */
export function toPickedAttachment(asset: ImagePickerAsset): PickedAttachment | null {
  let type: MediaType | null = null;
  if (asset.type === 'image' || asset.type === 'video') {
    type = asset.type;
  } else if (asset.mimeType?.startsWith('image/')) {
    type = 'image';
  } else if (asset.mimeType?.startsWith('video/')) {
    type = 'video';
  }
  if (!type) return null;

  return {
    uri: asset.uri,
    type,
    width: asset.width,
    height: asset.height,
    fileName: asset.fileName ?? null,
    fileSize: asset.fileSize ?? null,
    durationMs: asset.duration ?? null,
    mimeType: asset.mimeType ?? null,
  };
}

/**
 * Client-side guard rails. Returns a human-readable error message when the
 * picked file violates the limits, or `null` when it is acceptable.
 */
export function validatePickedMedia(media: PickedAttachment): string | null {
  const size = media.fileSize ?? getLocalFileSize(media.uri);

  if (media.type === 'image') {
    if (size != null && size > MAX_IMAGE_BYTES) {
      return `Images must be ${formatMegabytes(MAX_IMAGE_BYTES)} or smaller (this one is ${formatMegabytes(size)}).`;
    }
    return null;
  }

  if (media.durationMs != null && media.durationMs > MAX_VIDEO_DURATION_MS) {
    const seconds = Math.round(media.durationMs / 1000);
    return `Videos must be 60 seconds or shorter (this one is ${seconds}s).`;
  }
  if (size != null && size > MAX_VIDEO_BYTES) {
    return `Videos must be ${formatMegabytes(MAX_VIDEO_BYTES)} or smaller (this one is ${formatMegabytes(size)}).`;
  }
  return null;
}

async function getImageDimensions(uri: string): Promise<{ width: number; height: number } | null> {
  try {
    return await RNImage.getSize(uri);
  } catch {
    return null;
  }
}

/**
 * Resizes an image to at most 1080 px wide (never upscales) and re-encodes it
 * as JPEG at 0.7 quality before upload. Returns the local URI of the result.
 */
export async function prepareImageForUpload(uri: string): Promise<string> {
  const dimensions = await getImageDimensions(uri);
  const context = ImageManipulator.manipulate(uri);

  // If dimensions are unknown, bound the width to be safe.
  const shouldResize = dimensions == null || dimensions.width > MAX_IMAGE_WIDTH;
  if (shouldResize) {
    context.resize({ width: MAX_IMAGE_WIDTH });
  }

  const image = await context.renderAsync();
  const saved = await image.saveAsync({
    compress: IMAGE_JPEG_QUALITY,
    format: SaveFormat.JPEG,
  });
  return saved.uri;
}

type UploadErrorBody = {
  error?: { message?: string };
};

/**
 * Uploads a local image or video file to Cloudinary using an unsigned upload
 * preset (`POST /v1_1/<cloud_name>/auto/upload`).
 *
 * - Images are resized/compressed on-device first.
 * - `onProgress` receives a 0..1 fraction while the request body is sent.
 * - Only the Cloudinary `secure_url` and the media type are returned so the
 *   caller can store them in `messages`.
 */
export async function uploadMediaToCloudinary(
  uri: string,
  type: MediaType,
  onProgress?: UploadProgressCallback,
): Promise<CloudinaryUploadResult> {
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_UPLOAD_PRESET) {
    throw new Error(
      'Cloudinary is not configured. Set EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME and ' +
        'EXPO_PUBLIC_CLOUDINARY_UPLOAD_PRESET in .env, then restart Expo with a clean cache.',
    );
  }

  let uploadUri = uri;
  let fileName: string;
  let mimeType: string;

  if (type === 'image') {
    uploadUri = await prepareImageForUpload(uri);
    mimeType = 'image/jpeg';
    fileName = `chat-${Date.now()}.jpg`;

    const compressedSize = getLocalFileSize(uploadUri);
    if (compressedSize != null && compressedSize > MAX_IMAGE_BYTES) {
      throw new Error('The compressed image is still larger than 10 MB.');
    }
  } else {
    const extension = extensionOf(uri);
    fileName = `chat-${Date.now()}.${extension || 'mp4'}`;
    mimeType = mimeTypeForVideo(uri);

    const videoSize = getLocalFileSize(uri);
    if (videoSize != null && videoSize > MAX_VIDEO_BYTES) {
      throw new Error('Videos must be 50 MB or smaller.');
    }
  }

  const form = new FormData();
  form.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);

  // React Native's FormData accepts a `{ uri, name, type }` file descriptor.
  // On web, the picked URI is a blob:/data: URL and is sent as a real Blob.
  type ReactNativeFilePart = { uri: string; name: string; type: string };
  const send = (filePart: Blob | ReactNativeFilePart) => {
    return new Promise<CloudinaryUploadResult>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/auto/upload`);

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress?.(Math.min(1, event.loaded / event.total));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading to Cloudinary.'));
      xhr.onabort = () => reject(new Error('Upload was cancelled.'));
      xhr.ontimeout = () => reject(new Error('Upload timed out. Please try again.'));

      xhr.onload = () => {
        let body: { secure_url?: string } & UploadErrorBody = {};
        try {
          body = JSON.parse(xhr.responseText) as { secure_url?: string } & UploadErrorBody;
        } catch {
          reject(new Error(`Unexpected Cloudinary response (HTTP ${xhr.status}).`));
          return;
        }

        if (xhr.status < 200 || xhr.status >= 300 || !body.secure_url) {
          reject(new Error(body.error?.message ?? `Cloudinary upload failed (HTTP ${xhr.status}).`));
          return;
        }

        onProgress?.(1);
        resolve({ url: body.secure_url, type });
      };

      form.append('file', filePart as unknown as Blob);
      xhr.send(form);
    });
  };

  if (Platform.OS === 'web') {
    let blob: Blob;
    try {
      const response = await fetch(uploadUri);
      blob = await response.blob();
    } catch {
      throw new Error('Could not read the selected file.');
    }
    return send(blob);
  }

  return send({ uri: uploadUri, name: fileName, type: mimeType });
}
