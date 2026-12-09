/** Escapes a value for a double-quoted XML attribute or a text node (an apostrophe needs no escaping there). */
export const escapeXml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
