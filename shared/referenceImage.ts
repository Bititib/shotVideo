// Original files only. Never use this limit for JSON bodies or upstream media.
export const REFERENCE_IMAGE_INPUT_BYTES = 500 * 1024 * 1024;
export const REFERENCE_IMAGE_CHUNK_BYTES = 1024 * 1024;
export const REFERENCE_IMAGE_DEFAULT_OUTPUT = 3 * 1024 * 1024;
export const REFERENCE_IMAGE_MJ_OUTPUT = 10 * 1024 * 1024;
export const REFERENCE_IMAGE_FAST_CHUNK = 4 * REFERENCE_IMAGE_CHUNK_BYTES;
