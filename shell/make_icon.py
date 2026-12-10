# 不依赖 PIL，直接写一张 512x512 的 PNG 作为图标源
import struct, zlib, math
W = H = 512
rows = []
for y in range(H):
    row = bytearray([0])
    for x in range(W):
        # 圆角方块底
        r = 96
        dx = max(r - x, 0, x - (W - 1 - r)); dy = max(r - y, 0, y - (H - 1 - r))
        inside = dx * dx + dy * dy <= r * r
        if not inside:
            row += bytes([0, 0, 0, 0]); continue
        cx, cy = x - W / 2, y - H / 2
        d = math.hypot(cx, cy)
        if 120 <= d <= 168:
            row += bytes([59, 130, 246, 255])   # 蓝色圆环
        elif d < 60:
            row += bytes([241, 243, 247, 255])  # 中心白点
        else:
            row += bytes([17, 18, 20, 255])     # 深色底
    rows.append(bytes(row))
raw = b"".join(rows)
def chunk(t, d):
    c = struct.pack(">I", len(d)) + t + d
    return c + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
open("icon-src.png", "wb").write(png)
print("icon-src.png", len(png))
