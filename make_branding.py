#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Branding processor for VORTEX Gravity / Grupo Vórtice.
Genera:
  assets/vortex-logo.png   - isologo completo con fondo transparente (umbral de tolerancia para JPG)
  assets/vortex-mark.png   - espiral solo (mitad izquierda), cuadrada, centrada, transparente
  assets/icon.ico          - icono multiresoluci�n (256,128,64,48,32,16) desde vortex-mark.png
"""from PIL import Image, ImageFilter
import os

ASSETS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets")
SRC_JPG = os.path.join(ASSETS, "vortex_core_isologo_transparente.jpg")
SRC_PNG = os.path.join(ASSETS, "vortex_core_isologo_transparente.png")

DARK_THRESHOLD = 35  # píxel considerado fondo si max(R,G,B) < 35


def load_source():
    if os.path.exists(SRC_PNG):
        return Image.open(SRC_PNG).convert("RGBA")
    if os.path.exists(SRC_JPG):
        return Image.open(SRC_JPG).convert("RGB")
    raise FileNotFoundError("No se encontró el isologo de origen en assets/")


def make_transparent(im):
    """Elimina fondo oscuro (artefactos de compresión JPG incluidos) dejando alfa 0.
    Suaviza bordes para evitar halo negro."""
    if im.mode != "RGBA":
        im = im.convert("RGBA")
    w, h = im.size
    datas = list(im.getdata())
    new_data = []
    for r, g, b, a in datas:
        m = max(r, g, b)
        if m < DARK_THRESHOLD:
            new_data.append((0, 0, 0, 0))
        else:
            soft = int(a * max(0, (m - DARK_THRESHOLD)) / max(1, 60 - DARK_THRESHOLD))
            new_data.append((r, g, b, max(a, soft)))
    out = Image.new("RGBA", (w, h))
    out.putdata(new_data)
    # Un ligero blur para suavizar transiciones de borde
    return out.filter(ImageFilter.GaussianBlur(0.6))


def content_bbox(im):
    """Bounding box del contenido no transparente / no oscuro."""
    if im.mode != "RGBA":
        im = im.convert("RGBA")
    datas = list(im.getdata())
    w, h = im.size
    xs, ys = [], []
    for y in range(h):
        base = y * w
        for x in range(w):
            r, g, b, a = datas[base + x]
            if a > 40 and max(r, g, b) >= DARK_THRESHOLD:
                xs.append(x)
                ys.append(y)
    if not xs:
        return (0, 0, w, h)
    pad = 4
    return (
        max(0, min(xs) - pad),
        max(0, min(ys) - pad),
        min(w, max(xs) + pad),
        min(h, max(ys) + pad),
    )


def spiral_mark_bbox(im):
    """
    Recorta únicamente la mitad izquierda donde está la espiral morada.
    La espiral suele ocupar el tercio/mitad izquierda; el texto está a la derecha.
    Tomamos la mitad izquierda del contenido y su bounding box.
    """
    w, h = im.size
    # Mitad izquierda de la imagen completa
    left_half = im.crop((0, 0, w // 2, h))
    bbox = content_bbox(left_half)
    # Ajustar bbox a coordenadas de la imagen original (misma ya que empezó en 0)
    return bbox


def square_center(im, bbox, pad=20):
    """Crea un lienzo cuadrado transparente y centra el recorte del bbox."""
    x0, y0, x1, y1 = bbox
    cx = (x0 + x1) / 2
    cy = (y0 + y1) / 2
    size = int(max(x1 - x0, y1 - y0) + 2 * pad)
    sq = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    sx = int(cx - size / 2)
    sy = int(cy - size / 2)
    region = im.crop((
        max(0, sx), max(0, sy),
        min(im.width, sx + size), min(im.height, sy + size),
    ))
    sq.paste(region, (max(0, -sx), max(0, -sy)))
    return sq


def main():
    os.makedirs(ASSETS, exist_ok=True)
    src = load_source()
    print(f"Origen: {src.size} {src.mode}")

    # 1. Isologo completo con fondo transparente
    logo = make_transparent(src)
    bbox = content_bbox(logo)
    logo_crop = logo.crop(bbox)
    logo_crop.save(os.path.join(ASSETS, "vortex-logo.png"))
    print(f"Generado vortex-logo.png: {logo_crop.size}")

    # 2. Marca solo espiral (mitad izquierda), cuadrada centrada
    mark_bbox = spiral_mark_bbox(logo)
    mark = square_center(logo, mark_bbox)
    mark.save(os.path.join(ASSETS, "vortex-mark.png"))
    print(f"Generado vortex-mark.png: {mark.size}")

    # 3. Icono multiresolución ICO
    sizes = [256, 128, 64, 48, 32, 16]
    ico_images = []
    base = mark.convert("RGBA")
    for s in sizes:
        ico_images.append(base.resize((s, s), Image.LANCZOS))
    ico_path = os.path.join(ASSETS, "icon.ico")
    ico_images[0].save(
        ico_path,
        format="ICO",
        sizes=[(im.width, im.height) for im in ico_images],
    )
    print(f"Generado icon.ico: {sizes}")
    print("Listo.")


if __name__ == "__main__":
    main()
