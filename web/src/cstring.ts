const decoder = new TextDecoder();

/** Read a NUL-terminated UTF-8 string from `bytes` starting at `ptr` (up to the whole buffer). */
export function readCString(bytes: Uint8Array, ptr: number): string {
  if (!ptr) return "";
  let end = ptr;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return decoder.decode(bytes.slice(ptr, end));
}
