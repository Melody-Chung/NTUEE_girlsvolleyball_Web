"""Validate and clean uploaded photos.

Every image is decoded and re-encoded with Pillow, which
  * rejects anything that is not really an image (extension/MIME spoofing, polyglots),
  * drops EXIF/XMP metadata such as GPS location and phone model,
  * applies the EXIF rotation so photos are not sideways after the metadata is gone,
  * caps the resolution so a 50 MP photo does not fill the disk,
  * refuses decompression bombs (Image.MAX_IMAGE_PIXELS).
"""
from __future__ import annotations

import io

from PIL import Image, ImageOps, UnidentifiedImageError

Image.MAX_IMAGE_PIXELS = 60_000_000
MAX_SIDE = 3200
ALLOWED_FORMATS = {"JPEG": ("jpg", "image/jpeg"), "PNG": ("png", "image/png"), "WEBP": ("webp", "image/webp"),
                   "GIF": ("gif", "image/gif")}


THUMB_SIDE = 640


class ImageRejected(ValueError):
    pass


def make_thumbnail(content: bytes) -> bytes:
    """Small JPEG for grids (first frame for GIFs)."""
    with Image.open(io.BytesIO(content)) as image:
        image.seek(0)
        thumb = image.convert("RGB")
        thumb.thumbnail((THUMB_SIDE, THUMB_SIDE))
        out = io.BytesIO()
        thumb.save(out, "JPEG", quality=82, optimize=True, progressive=True)
        return out.getvalue()


def clean_image(content: bytes) -> tuple[bytes, str, str]:
    """Return (clean bytes, extension, mime) or raise ImageRejected."""
    if not content:
        raise ImageRejected("檔案是空的。")
    try:
        with Image.open(io.BytesIO(content)) as probe:
            fmt = probe.format
            probe.verify()
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise ImageRejected("不是支援的圖片格式（請用 JPG、PNG、WebP 或 GIF）。") from error
    if fmt not in ALLOWED_FORMATS:
        raise ImageRejected("不是支援的圖片格式（請用 JPG、PNG、WebP 或 GIF）。")
    ext, mime = ALLOWED_FORMATS[fmt]
    try:
        image = Image.open(io.BytesIO(content))
        if fmt == "GIF" and getattr(image, "is_animated", False):
            # Animated GIFs carry no GPS EXIF; keep them as-is after the format check above.
            return content, ext, mime
        image = ImageOps.exif_transpose(image)
        image.thumbnail((MAX_SIDE, MAX_SIDE))
        out = io.BytesIO()
        if fmt == "JPEG":
            image.convert("RGB").save(out, "JPEG", quality=88, optimize=True, progressive=True)
        elif fmt == "PNG":
            image.save(out, "PNG", optimize=True)
        elif fmt == "WEBP":
            image.save(out, "WEBP", quality=88)
        else:
            image.save(out, "GIF")
        return out.getvalue(), ext, mime
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        raise ImageRejected("圖片無法處理，可能已損毀。") from error
