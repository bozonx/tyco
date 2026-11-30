import { invokeDesktop } from './invoke'

export async function copyImageToClipboard(image: HTMLImageElement) {
  const width = image.naturalWidth
  const height = image.naturalHeight
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not read image pixels')
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(0, 0, width, height)
  await invokeDesktop('copy_image', {
    bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    meta: { width, height },
  })
}
