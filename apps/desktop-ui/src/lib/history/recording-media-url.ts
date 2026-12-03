/** The recording URI served by the desktop media protocol. */
export function createRecordingMediaUrl(
  dialogId: string,
  file: string,
  convert: (path: string, protocol: string) => string
): string {
  const url = new URL(convert('', 'tyco-media'))
  url.pathname = `/recording/${encodeURIComponent(dialogId)}/${encodeURIComponent(file)}`
  return url.href
}
