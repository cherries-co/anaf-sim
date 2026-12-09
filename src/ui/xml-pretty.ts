/** Indents XML for display when it arrives on a single line; formatted XML is shown as sent. */
export const prettyXml = (xml: string): string => {
  if (xml.trim().split('\n').length > 3) return xml
  const parts =
    xml
      .trim()
      .replace(/>\s+</g, '><')
      .match(/<[^>]+>|[^<]+/g) ?? []
  let depth = 0
  let output = ''
  let inline = false
  for (const part of parts) {
    if (part.startsWith('</')) {
      depth = Math.max(0, depth - 1)
      output += inline ? part : `\n${'  '.repeat(depth)}${part}`
      inline = false
    } else if (part.startsWith('<')) {
      output += `${output ? '\n' : ''}${'  '.repeat(depth)}${part}`
      if (!part.endsWith('/>') && !part.startsWith('<?') && !part.startsWith('<!')) depth += 1
      inline = false
    } else {
      output += part
      inline = true
    }
  }
  return output
}
