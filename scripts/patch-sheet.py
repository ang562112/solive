"""입·눈 패치 시트 그림 (Task NET) — scripts/build-patch-sheet.mjs 가 부른다.

    python -I scripts/patch-sheet.py <plan.json> <out.webp>

plan.json = { "size": [폭, 높이], "cells": [{ "file": 컷 JPEG, "rect": [x, y, 폭, 높이], "at": [시트 x, 시트 y] }, …] }
컷을 RGB 로 풀어(libjpeg — Chrome 과 같은 픽셀) 사각형을 그대로 옮기고 무손실 WebP 로 저장한 뒤, 다시 읽어 칸마다 픽셀이 같은지 본다.
"""
import json
import sys

import numpy as np
from PIL import Image

plan_path, out_path = sys.argv[1:3]
plan = json.load(open(plan_path, encoding='utf-8'))
W, H = plan['size']
sheet = Image.new('RGB', (W, H), (0, 0, 0))
cache = {}
for c in plan['cells']:
    if c['file'] not in cache:
        cache[c['file']] = Image.open(c['file']).convert('RGB')
    x, y, w, h = c['rect']
    sheet.paste(cache[c['file']].crop((x, y, x + w, y + h)), tuple(c['at']))
sheet.save(out_path, 'WEBP', lossless=True, quality=100, method=6, exact=True)

back = np.asarray(Image.open(out_path).convert('RGB'))
for c in plan['cells']:
    x, y, w, h = c['rect']
    sx, sy = c['at']
    want = np.asarray(cache[c['file']])[y:y + h, x:x + w]
    if not np.array_equal(back[sy:sy + h, sx:sx + w], want):
        sys.exit(f'lossless check failed: {c}')
print(f'patch sheet {W}x{H}, {len(plan["cells"])} cells, lossless check ok')
