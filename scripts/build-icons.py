"""生成「行测经纬」的应用图标。需要 Pillow；产物提交到 assets/img，日常使用无需运行。"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "img"
OUT.mkdir(parents=True, exist_ok=True)
FONT = Path(r"C:\Windows\Fonts\msyhbd.ttc")
if not FONT.exists():
    FONT = Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc")

GOLD_TOP = (208, 166, 92)
GOLD_BOTTOM = (148, 99, 42)
CREAM = (255, 247, 228, 255)


def gradient(size: int) -> Image.Image:
    image = Image.new("RGBA", (size, size))
    pixels = image.load()
    for y in range(size):
        t = y / max(1, size - 1)
        color = tuple(round(a + (b - a) * t) for a, b in zip(GOLD_TOP, GOLD_BOTTOM))
        for x in range(size):
            # 左上微亮，右下微暗，让纯色块有一点纸面与金属之间的温润感。
            light = max(0.0, 1 - (x / size * 0.42 + y / size * 0.58)) * 0.10
            pixels[x, y] = tuple(min(255, round(c + (255 - c) * light)) for c in color) + (255,)
    return image


def draw_icon(size: int, *, rounded: bool, safe: bool = False) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    plate = gradient(size)
    if rounded:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle(
            (int(size * 0.035), int(size * 0.035), int(size * 0.965), int(size * 0.965)),
            radius=int(size * 0.225), fill=255,
        )
        canvas.paste(plate, (0, 0), mask)
        draw = ImageDraw.Draw(canvas)
        inset = int(size * 0.085)
        draw.rounded_rectangle(
            (inset, inset, size - inset, size - inset),
            radius=int(size * 0.18), outline=(255, 239, 202, 70), width=max(1, round(size * 0.008)),
        )
    else:
        canvas = plate
        draw = ImageDraw.Draw(canvas)

    font_size = round(size * (0.47 if safe else 0.57))
    font = ImageFont.truetype(str(FONT), font_size)
    # 用实际字形包围盒居中，避免中文字体的行高造成视觉偏高。
    box = draw.textbbox((0, 0), "行", font=font)
    x = (size - (box[2] - box[0])) / 2 - box[0]
    y = (size - (box[3] - box[1])) / 2 - box[1] - size * 0.012
    draw.text((x + max(1, size * 0.01), y + max(1, size * 0.012)), "行", font=font, fill=(74, 45, 15, 90))
    draw.text((x, y), "行", font=font, fill=CREAM)
    return canvas


draw_icon(192, rounded=True).save(OUT / "icon-192.png")
draw_icon(512, rounded=True).save(OUT / "icon-512.png")
draw_icon(512, rounded=False, safe=True).save(OUT / "icon-maskable-512.png")
draw_icon(180, rounded=False, safe=True).convert("RGB").save(OUT / "apple-touch-icon.png", quality=95)
print("icons written:", ", ".join(sorted(p.name for p in OUT.glob("*.png"))))
