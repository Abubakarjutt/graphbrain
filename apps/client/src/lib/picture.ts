/** The largest avatar is 44 pixels, on screens with up to 3 of their own for each. */
const SIZE = 160

export class PictureError extends Error {
  constructor() {
    super('This file is not a picture that can be used. Choose a JPEG, PNG or WebP file.')
  }
}

/** The middle of a picture, small. This also leaves out the place where it was taken. */
export async function squarePhoto(file: Blob): Promise<Blob> {
  const picture = await createImageBitmap(file).catch(() => {
    throw new PictureError()
  })
  const side = Math.min(picture.width, picture.height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff' // behind what is transparent
  context.fillRect(0, 0, SIZE, SIZE)
  context.imageSmoothingQuality = 'high'
  context.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, SIZE, SIZE)
  picture.close()
  const photo = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88))
  if (!photo) throw new PictureError()
  return photo
}
