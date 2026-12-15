import type { Engine } from '../../engine/engine';

export interface TextureLoadOptions {
  generateMipmaps?: boolean;
  anisotropy?: number;
  /** Mipmap minification filter when generateMipmaps is true. Defaults to 'bilinear' (LINEAR_MIPMAP_NEAREST). */
  mipmapFilter?: 'bilinear' | 'trilinear';
}

export class TextureLoader {
  constructor(private engine: Engine) {}

  load(src: string, options?: TextureLoadOptions): Promise<WebGLTexture> {
    const gl = this.engine.gl;
    const generateMipmaps = options?.generateMipmaps !== false;
    const requestedAnisotropy = options?.anisotropy ?? 1;
    const mipmapFilter = options?.mipmapFilter ?? 'bilinear';

    return fetch(src, { mode: 'cors' })
      .then((res) => res.blob())
      .then((blob) => createImageBitmap(blob, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' }))
      .then((bitmap) => {
        try {
          const texture = gl.createTexture();
          if (!texture) {
            throw new Error('TextureLoader: failed to create WebGLTexture');
          }
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
          // Prevent sampling from opposite texture edge at UV island borders.
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          if (generateMipmaps) {
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(
              gl.TEXTURE_2D,
              gl.TEXTURE_MIN_FILTER,
              mipmapFilter === 'trilinear' ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR_MIPMAP_NEAREST,
            );
          } else {
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          }
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          if (requestedAnisotropy > 1) {
            const { ext, maxAnisotropy } = this.engine.getAnisotropyInfo();
            if (ext) {
              gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(requestedAnisotropy, maxAnisotropy));
            }
          }
          gl.bindTexture(gl.TEXTURE_2D, null);
          return texture;
        } finally {
          bitmap.close();
        }
      });
  }
}
