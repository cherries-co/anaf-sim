/**
 * A Content-Disposition header that survives any invoice number: an ASCII
 * fallback `filename` plus the RFC 5987 `filename*` with the real name.
 * (Header values must be Latin-1; `FĂ-0042` in a plain `filename` throws.)
 */
export const contentDisposition = (kind: 'attachment' | 'inline', filename: string): string => {
  const fallback = filename.replace(/[^A-Za-z0-9._-]/g, '_')
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}
