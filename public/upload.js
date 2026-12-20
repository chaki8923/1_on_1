// A new key for every attempt keeps interrupted uploads unreadable in staging.
export const partBytes = 4_000_000;

export function partParameters(index, id, size) {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setUint32(8, index);
  return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id + '/' + size) };
}

export async function sendRecording(api, base, file, headers, split, progress) {
  const path = base + '/audio';
  if (!split || file.size <= partBytes) return api(path, 'POST', file, headers);

  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const id = headers['X-Upload-Id'];
  for (let start = 0; start < file.size; start += partBytes) {
    const index = start / partBytes;
    const part = file.slice(start, start + partBytes);
    const bytes = await crypto.subtle.encrypt(partParameters(index, id, file.size), key, await part.arrayBuffer());
    await api(path + '/parts/' + index, 'POST', new Blob([bytes]), { 'X-Upload-Id': id });
    progress?.(Math.floor(100 * (start + part.size) / file.size));
  }
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  return api(path + '/complete', 'POST', {
    key: btoa(String.fromCharCode(...raw)), size: file.size, type: file.type.split(';')[0].toLowerCase(),
  }, { ...headers, 'X-Recording-Consent': 'confirmed' });
}
