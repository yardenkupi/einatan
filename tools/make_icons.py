# Draw the app icons: a pale speech bubble with a honey heart on plum.
# Usage: python -I tools/make_icons.py <app folder>
import math, pathlib, sys
from PIL import Image, ImageDraw
app = pathlib.Path(sys.argv[1])
PLUM, BUBBLE, HONEY = (123, 63, 104), (242, 229, 238), (233, 180, 76)
def icon(size, padded):
    s = 4 * size  # draw large, then downsample for smooth edges
    img = Image.new("RGB", (s, s), PLUM)
    d = ImageDraw.Draw(img)
    m = 0.22 * s if padded else 0.14 * s   # maskable icons keep a safe zone
    w = s - 2 * m
    top, bottom = m + 0.04 * w, m + 0.74 * w
    d.rounded_rectangle([m, top, s - m, bottom], radius=0.16 * w, fill=BUBBLE)
    d.polygon([(m + 0.22 * w, bottom - 2), (m + 0.22 * w, m + 0.96 * w), (m + 0.46 * w, bottom - 2)], fill=BUBBLE)
    cx, cy, r = s / 2, (top + bottom) / 2 - 0.02 * w, 0.115 * w
    d.ellipse([cx - 2 * r, cy - 1.3 * r, cx, cy + 0.7 * r], fill=HONEY)
    d.ellipse([cx, cy - 1.3 * r, cx + 2 * r, cy + 0.7 * r], fill=HONEY)
    # Join the two lobes to the tip along tangent lines, so the outline has no kinks.
    tip = (cx, cy + 2.1 * r)
    points = []
    for side in (-1, 1):
        ox, oy = cx + side * r, cy - 0.3 * r
        dx, dy = tip[0] - ox, tip[1] - oy
        dist = math.hypot(dx, dy)
        base = math.atan2(dy, dx)
        off = math.acos(r / dist)
        ang = base + off if side < 0 else base - off
        points.append((ox + r * math.cos(ang), oy + r * math.sin(ang)))
    d.polygon([points[0], (cx, cy - 0.3 * r), points[1], tip], fill=HONEY)
    return img.resize((size, size), Image.LANCZOS)
icon(192, False).save(app / "icon-192.png")
icon(512, False).save(app / "icon-512.png")
icon(512, True).save(app / "icon-maskable-512.png")
icon(180, False).save(app / "apple-touch-icon.png")
print("ok")
