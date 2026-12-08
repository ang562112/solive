"""상품 그림 원본과 공개 미리보기를 만든다 (Task 7 · Task G).

    ~/.hermes/hermes-agent/venv/bin/python -I scripts/products/build-images.py              전부
    ~/.hermes/hermes-agent/venv/bin/python -I scripts/products/build-images.py stickers icons 일부만(아래 묶음 이름)

묶음: winter(Task 7 의 세 상품 — 배경화면·컬렉션·겨울 음성팩 표지) · holiday · starlight · stickers · icons · voice-covers ·
      name-voice(Task F1 — 이름 불러 주는 보이스 표지만)

읽는 것: assets-private/_raw/*.png (scripts/products/gen.sh 결과), assets-private/solumi_collection/message.png
          (scripts/products/message-card.mjs 결과 — 이 스크립트보다 먼저 돌린다)
만드는 것 (유료 원본, git 제외):
  assets-private/solumi_wallpaper/desktop-2560x1440.jpg   1672x941 생성 → 16:9 가운데 자르기 → Lanczos 업스케일
  assets-private/solumi_wallpaper/phone-1440x3120.jpg     841x1870 생성 → 9:19.5 가운데 자르기 → Lanczos 업스케일
  assets-private/solumi_collection/01..04.jpg             1024x1536 생성 해상도 그대로 (업스케일 없음)
만드는 것 (공개 미리보기, public/img/products/):
  solumi_winter_voice.jpg   음성팩 카드 그림 640x640 (원본이 아닌 표지 그림)
  solumi_wallpaper.jpg      두 장을 작게(가로 820 · 세로 높이 560) 줄여 한 장에 + "SOLIVE PREVIEW" 워터마크, 1200x675
  solumi_collection.jpg     다섯 장을 작게 줄여 흐리게(가우스 반경 7) 부채꼴로, 1200x675

Task G (새 상품 6개):
  assets-private/solumi_holiday_wallpaper/desktop-2560x1440.jpg · phone-1440x3120.jpg   겨울밤 배경화면(_raw/winter-*)
  assets-private/solumi_starlight_art/01..03.jpg                                       별빛 일러스트(_raw/starlight-0N) 1024x1536
  assets-private/solumi_sticker_pack/sticker-0N-<표정>.png   512x512 투명 배경, 표정 컷(scripts/character/raw)을 동그랗게 잘라
                                                              흰 테두리 + 그림자 + 장식(별·하트·물음표 …) — 새로 그리지 않아 얼굴이 원화와 같다
  assets-private/solumi_icon_set/icon-0N-<표정>-<색>.jpg       1024x1024, 표정 컷을 원 안에 + 색 배경(표정별·배경색별 6장)
  public/img/products/solumi_morning_voice.jpg · solumi_birthday_voice.jpg              음성팩 표지 640x640(_raw/*-cover)
  public/img/products/solumi_holiday_wallpaper.jpg · solumi_starlight_art.jpg · solumi_sticker_pack.jpg · solumi_icon_set.jpg
                                                              흐림 또는 작게 + "SOLIVE PREVIEW" 합성 1200x675

Task F1:
  public/img/products/solumi_name_voice.jpg                   이름 불러 주는 보이스 표지 640x640(_raw/name-cover)
"""
import math
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
RAW = os.path.join(ROOT, 'assets-private', '_raw')
PRIV = os.path.join(ROOT, 'assets-private')
PUB = os.path.join(ROOT, 'public', 'img', 'products')
FRAMES = os.path.join(ROOT, 'scripts', 'character', 'raw')   # 솔루미 표정 컷 원본 1254x1254 (git 제외, R15)
BG = (16, 16, 28)            # #10101C
SURFACE = (28, 27, 43)       # #1C1B2B
TEXT = (245, 243, 255)       # #F5F3FF
GOLD = (216, 184, 120)       # #D8B878
FONT = '/System/Library/Fonts/Avenir Next.ttc'
FONT_DEMI = 2                # Avenir Next Demi Bold
WATERMARK = 'SOLIVE PREVIEW'

# 원본 이름 ← 생성 그림 (_raw). 후보를 다시 뽑았으면 여기만 바꾼다.
COLLECTION = {'01.jpg': 'collection-01.png', '02.jpg': 'collection-02.png', '03.jpg': 'collection-03.png', '04.jpg': 'collection-04.png'}
WALLPAPERS = {'desktop-2560x1440.jpg': ('wallpaper-desktop.png', 2560, 1440), 'phone-1440x3120.jpg': ('wallpaper-phone.png', 1440, 3120)}


def need(path):
    if not os.path.exists(path):
        sys.exit(f'missing {os.path.relpath(path, ROOT)}')
    return path


def save(im, path, fmt='JPEG', **kw):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    im.save(tmp, fmt, **kw)
    os.replace(tmp, path)
    w, h = im.size
    print(f'{os.path.relpath(path, ROOT)}  {w}x{h}  {os.path.getsize(path) // 1024} KB')


def save_jpg(im, path, quality=92):
    save(im.convert('RGB'), path, 'JPEG', quality=quality, subsampling=0, optimize=True, progressive=True)


def crop_to_ratio(im, rw, rh):
    """가운데를 기준으로 rw:rh 비율이 되게 자른다(남는 쪽만 잘림)."""
    w, h = im.size
    if w * rh > h * rw:      # 너무 넓다 → 양옆
        nw = round(h * rw / rh)
        x = (w - nw) // 2
        return im.crop((x, 0, x + nw, h))
    nh = round(w * rh / rw)  # 너무 높다 → 위아래
    y = (h - nh) // 2
    return im.crop((0, y, w, y + nh))


def rounded(im, r):
    mask = Image.new('L', im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, im.size[0] - 1, im.size[1] - 1), r, fill=255)
    out = im.convert('RGBA')
    out.putalpha(mask)
    return out


def shadow(size, r, blur=18, alpha=150):
    pad = blur * 3
    sh = Image.new('RGBA', (size[0] + pad * 2, size[1] + pad * 2), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((pad, pad, pad + size[0], pad + size[1]), r, fill=(0, 0, 0, alpha))
    return sh.filter(ImageFilter.GaussianBlur(blur)), pad


def spaced_text(draw, xy, text, font, fill, spacing):
    x, y = xy
    for ch in text:
        draw.text((x, y), ch, font=font, fill=fill)
        x += draw.textlength(ch, font=font) + spacing


def spaced_width(draw, text, font, spacing):
    return sum(draw.textlength(ch, font=font) for ch in text) + spacing * (len(text) - 1)


def watermark(im, opacity=58):
    """비스듬한 "SOLIVE PREVIEW" 줄무늬 + 가운데 배지."""
    w, h = im.size
    font = ImageFont.truetype(FONT, 26, index=FONT_DEMI)
    big = max(w, h) * 2
    layer = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    unit = spaced_width(d, WATERMARK, font, 4) + 90
    for row, y in enumerate(range(0, big, 120)):
        x0 = -(row % 2) * unit / 2
        x = x0
        while x < big:
            spaced_text(d, (x, y), WATERMARK, font, (255, 255, 255, opacity), 4)
            x += unit
    layer = layer.rotate(24, resample=Image.BICUBIC)
    layer = layer.crop(((big - w) // 2, (big - h) // 2, (big - w) // 2 + w, (big - h) // 2 + h))
    out = Image.alpha_composite(im.convert('RGBA'), layer)
    # 가운데 배지
    bf = ImageFont.truetype(FONT, 30, index=FONT_DEMI)
    d = ImageDraw.Draw(out)
    tw = spaced_width(d, WATERMARK, bf, 6)
    bw, bh = int(tw + 64), 64
    bx, by = (w - bw) // 2, (h - bh) // 2
    badge = Image.new('RGBA', out.size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(badge)
    bd.rounded_rectangle((bx, by, bx + bw, by + bh), 32, fill=(16, 16, 28, 175), outline=GOLD + (200,), width=2)
    spaced_text(bd, (bx + 32, by + 13), WATERMARK, bf, TEXT + (255,), 6)
    return Image.alpha_composite(out, badge)


def starfield(size, seed=7, n=140):
    """배경에 흩뿌린 작은 별(고정 시드)."""
    import random
    rnd = random.Random(seed)
    im = Image.new('RGBA', size, BG + (255,))
    # 위에서 아래로 면색 → 바탕색
    grad = Image.linear_gradient('L').resize(size)
    top = Image.new('RGBA', size, SURFACE + (255,))
    im = Image.composite(im, top, grad)
    d = ImageDraw.Draw(im)
    for _ in range(n):
        x, y = rnd.random() * size[0], rnd.random() * size[1]
        r = rnd.choice([0.8, 1.0, 1.2, 1.6])
        a = rnd.randint(60, 170)
        c = rnd.choice([(196, 181, 253), (245, 243, 255), GOLD])
        d.ellipse((x - r, y - r, x + r, y + r), fill=c + (a,))
    return im


def build_wallpapers(product_id='solumi_wallpaper', spec=WALLPAPERS):
    out = os.path.join(PRIV, product_id)
    made = {}
    for name, (raw, tw, th) in spec.items():
        src = Image.open(need(os.path.join(RAW, raw))).convert('RGB')
        cut = crop_to_ratio(src, tw, th)
        big = cut.resize((tw, th), Image.LANCZOS)
        print(f'  {raw} {src.size[0]}x{src.size[1]} → crop {cut.size[0]}x{cut.size[1]} → Lanczos x{tw / cut.size[0]:.2f}')
        save_jpg(big, os.path.join(out, name))
        made[name] = cut   # 미리보기는 업스케일 전 그림에서 줄인다
    return made


def build_collection():
    out = os.path.join(PRIV, 'solumi_collection')
    tiles = []
    for name, raw in COLLECTION.items():
        im = Image.open(need(os.path.join(RAW, raw))).convert('RGB')
        save_jpg(im, os.path.join(out, name))
        tiles.append(im)
    card = Image.open(need(os.path.join(out, 'message.png'))).convert('RGB')
    return tiles, card


def preview_voice(raw='voice-cover.png', product_id='solumi_winter_voice'):
    """음성팩 카드 그림(표지) 640x640 — 판매 원본이 아니다."""
    cover = Image.open(need(os.path.join(RAW, raw))).convert('RGB')
    cover = crop_to_ratio(cover, 1, 1).resize((640, 640), Image.LANCZOS)
    save_jpg(cover, os.path.join(PUB, f'{product_id}.jpg'), quality=84)


def preview_wallpaper(cuts, product_id='solumi_wallpaper', seed=11):
    W, H = 1200, 675
    canvas = starfield((W, H), seed=seed)
    desk = cuts['desktop-2560x1440.jpg'].resize((820, 461), Image.LANCZOS)
    phone_h = 560
    phone = cuts['phone-1440x3120.jpg']
    phone = phone.resize((round(phone.size[0] * phone_h / phone.size[1]), phone_h), Image.LANCZOS)
    gap = 48
    total = desk.size[0] + gap + phone.size[0]
    x0 = (W - total) // 2
    for im, x, r in ((desk, x0, 14), (phone, x0 + desk.size[0] + gap, 22)):
        y = (H - im.size[1]) // 2
        sh, pad = shadow(im.size, r)
        canvas.alpha_composite(sh, (x - pad, y - pad + 10))
        canvas.alpha_composite(rounded(im, r), (x, y))
    save_jpg(watermark(canvas), os.path.join(PUB, f'{product_id}.jpg'), quality=82)


def preview_collection(tiles, card):
    items = [tiles[0], tiles[2], tiles[1], tiles[3], card]       # 가운데 = 02(가장 밝은 그림), 메시지 카드는 오른쪽 끝
    preview_fan(items, 'solumi_collection', seed=23)


def preview_badge(canvas, size=22):
    """아래 가운데 "SOLIVE PREVIEW" 배지."""
    W, H = canvas.size
    d = ImageDraw.Draw(canvas)
    bf = ImageFont.truetype(FONT, size, index=FONT_DEMI)
    tw2 = spaced_width(d, WATERMARK, bf, 5)
    bw, bh = int(tw2 + 48), 46
    bx, by = (W - bw) // 2, H - bh - 22
    d.rounded_rectangle((bx, by, bx + bw, by + bh), 23, fill=(16, 16, 28, 210), outline=GOLD + (200,), width=2)
    spaced_text(d, (bx + 24, by + 9), WATERMARK, bf, TEXT + (255,), 5)


def preview_fan(items, product_id, seed, blur=7, spread=190):
    """세로 2:3 그림 N장을 작게 줄여 흐리게 부채꼴로 + 아래 배지, 1200x675. 가운데 장이 맨 위."""
    W, H = 1200, 675
    canvas = starfield((W, H), seed=seed)
    tw, th = 300, 450
    n = len(items)
    mid = (n - 1) / 2
    angles = [(i - mid) * (10 / max(mid, 1)) for i in range(n)]
    xs = [W / 2 + (i - mid) * spread for i in range(n)]
    order = sorted(range(n), key=lambda i: -abs(i - mid))          # 바깥부터 그려 가운데가 위
    for i in order:
        im = crop_to_ratio(items[i], 2, 3).resize((tw, th), Image.LANCZOS).filter(ImageFilter.GaussianBlur(blur))
        tile = rounded(im, 16)
        ImageDraw.Draw(tile).rounded_rectangle((0, 0, tw - 1, th - 1), 16, outline=GOLD + (150,), width=2)
        sh, pad = shadow((tw, th), 16, blur=16, alpha=170)
        holder = Image.new('RGBA', (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
        holder.alpha_composite(sh, (0, 12))
        holder.alpha_composite(tile, (pad, pad))
        holder = holder.rotate(-angles[i], resample=Image.BICUBIC, expand=True)
        cx, cy = xs[i], H / 2 + abs(i - mid) * 14
        canvas.alpha_composite(holder, (int(cx - holder.size[0] / 2), int(cy - holder.size[1] / 2)))
    preview_badge(canvas)
    save_jpg(canvas, os.path.join(PUB, f'{product_id}.jpg'), quality=82)


# ── Task G: 새 상품 6개 ──────────────────────────────────────────────────────────────────────────────────────────

HOLIDAY = {'desktop-2560x1440.jpg': ('winter-desktop.png', 2560, 1440), 'phone-1440x3120.jpg': ('winter-phone.png', 1440, 3120)}
STARLIGHT = {'01.jpg': 'starlight-01.png', '02.jpg': 'starlight-02.png', '03.jpg': 'starlight-03.png'}
VOICE_COVERS = {'solumi_morning_voice': 'morning-cover.png', 'solumi_birthday_voice': 'birthday-cover.png'}

ROSE = (240, 166, 202)
SKY = (147, 197, 253)
MINT = (134, 226, 200)        # 머리핀의 민트
LAVENDER = (196, 181, 253)
VIOLET = (167, 139, 250)      # #A78BFA
NAVY = (43, 42, 90)
PEACH = (250, 190, 160)
WHITE = (255, 255, 255)

# 스티커 8장: (파일 이름, 표정 컷, 자를 정사각 (가운데 x, 가운데 y, 한 변) — 표정 컷 1254 기준, 강조색, 장식)
STICKERS = [
    ('sticker-01-hello.png', 'hello', (600, 470, 900), SKY, 'wave'),
    ('sticker-02-happy.png', 'happy', (650, 440, 660), GOLD, 'sparkle'),
    ('sticker-03-thanks.png', 'thanks', (640, 520, 860), ROSE, 'hearts'),
    ('sticker-04-wow.png', 'surprised', (650, 440, 660), SKY, 'bang'),
    ('sticker-05-hmm.png', 'thinking', (660, 500, 720), MINT, 'question'),
    ('sticker-06-sleepy.png', 'blink', (650, 440, 660), NAVY, 'moon'),
    ('sticker-07-smile.png', 'idle', (650, 440, 660), LAVENDER, 'star'),
    ('sticker-08-sing.png', 'speaking_a', (650, 440, 660), PEACH, 'note'),
]
# 프로필 아이콘 6장: (파일 이름, 표정 컷, 자를 정사각, 배경색)
ICONS = [
    ('icon-01-smile-lavender.jpg', 'idle', (650, 470, 860), (184, 164, 246)),
    ('icon-02-happy-gold.jpg', 'happy', (650, 470, 860), (222, 192, 130)),
    ('icon-03-hello-sky.jpg', 'hello', (600, 480, 1000), (138, 186, 246)),
    ('icon-04-thanks-rose.jpg', 'thanks', (640, 540, 900), (236, 160, 196)),
    ('icon-05-wow-mint.jpg', 'surprised', (650, 470, 860), (124, 212, 188)),
    ('icon-06-hmm-navy.jpg', 'thinking', (660, 490, 880), (40, 38, 84)),
]
SS = 4   # 도형은 4배로 그린 뒤 줄여 가장자리를 매끈하게


def frame_crop(name, box, size):
    """표정 컷 원본에서 (cx, cy, side) 정사각을 잘라 size 로. 그림 밖으로 나가면 안쪽으로 밀어 넣는다."""
    im = Image.open(need(os.path.join(FRAMES, f'{name}.png'))).convert('RGB')
    cx, cy, side = box
    side = min(side, *im.size)
    x = min(max(0, round(cx - side / 2)), im.size[0] - side)
    y = min(max(0, round(cy - side / 2)), im.size[1] - side)
    return im.crop((x, y, x + side, y + side)).resize((size, size), Image.LANCZOS)


def star_points(cx, cy, r, inner=0.2):
    pts = []
    for k in range(8):
        a = -math.pi / 2 + k * math.pi / 4
        rr = r if k % 2 == 0 else r * inner
        pts.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    return pts


def heart_points(cx, cy, s):
    pts = []
    for k in range(80):
        t = 2 * math.pi * k / 80
        x = 16 * math.sin(t) ** 3
        y = 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)
        pts.append((cx + x * s / 16, cy - y * s / 16))
    return pts


def outlined(draw_fn, size, rim, rim_color=WHITE + (255,)):
    """draw_fn(draw, grow) 로 그린 모양에 흰 테두리(rim px)를 둘러 RGBA 한 장으로."""
    body = Image.new('RGBA', size, (0, 0, 0, 0))
    draw_fn(ImageDraw.Draw(body), 0)
    a = body.getchannel('A')
    # 넓히기: 흐린 뒤 낮은 문턱으로 자른다(MaxFilter 는 4배 캔버스에서 너무 느리다). 줄일 때 가장자리가 매끈해진다.
    halo = a.filter(ImageFilter.GaussianBlur(rim * 0.55)).point(lambda v: 255 if v > 6 else 0) if rim else a
    out = Image.new('RGBA', size, (0, 0, 0, 0))
    out.paste(Image.new('RGBA', size, rim_color), (0, 0), halo)
    out.alpha_composite(body)
    return out


def decorate(kind, color, n):
    """스티커 장식(n = 4배 캔버스 한 변). 흰 테두리를 두른 도형만 — 글자 없음."""
    c = color + (255,)
    g = GOLD + (255,)
    u = n / 512                                   # 512 기준 1px
    shapes = []                                   # (그리는 함수)
    if kind == 'wave':
        shapes.append(lambda d, _: d.polygon(star_points(70 * u, 150 * u, 34 * u), fill=g))
        shapes.append(lambda d, _: d.polygon(star_points(118 * u, 82 * u, 20 * u), fill=c))
        shapes.append(lambda d, _: d.polygon(star_points(452 * u, 96 * u, 26 * u), fill=LAVENDER + (255,)))
    elif kind == 'sparkle':
        shapes.append(lambda d, _: d.polygon(star_points(440 * u, 92 * u, 40 * u), fill=g))
        shapes.append(lambda d, _: d.polygon(star_points(468 * u, 186 * u, 20 * u), fill=g))
        shapes.append(lambda d, _: d.polygon(heart_points(70 * u, 96 * u, 30 * u), fill=ROSE + (255,)))
    elif kind == 'hearts':
        shapes.append(lambda d, _: d.polygon(heart_points(438 * u, 96 * u, 40 * u), fill=c))
        shapes.append(lambda d, _: d.polygon(heart_points(476 * u, 196 * u, 22 * u), fill=c))
        shapes.append(lambda d, _: d.polygon(heart_points(66 * u, 120 * u, 24 * u), fill=c))
    elif kind == 'bang':
        for k in range(5):
            a = math.radians(-150 + k * 22)
            r0, r1 = 70 * u, 112 * u
            x0, y0 = 432 * u, 150 * u
            shapes.append(lambda d, _, a=a, r0=r0, r1=r1, x0=x0, y0=y0: d.line(
                (x0 + r0 * math.cos(a), y0 + r0 * math.sin(a), x0 + r1 * math.cos(a), y0 + r1 * math.sin(a)), fill=c, width=int(10 * u)))
        shapes.append(lambda d, _: d.rounded_rectangle((416 * u, 90 * u, 450 * u, 180 * u), int(16 * u), fill=g))
        shapes.append(lambda d, _: d.ellipse((416 * u, 192 * u, 450 * u, 226 * u), fill=g))
    elif kind == 'question':
        font = ImageFont.truetype(FONT, int(150 * u), index=FONT_DEMI)
        shapes.append(lambda d, _: d.text((400 * u, 40 * u), '?', font=font, fill=c))
        shapes.append(lambda d, _: d.polygon(star_points(70 * u, 110 * u, 24 * u), fill=g))
    elif kind == 'moon':
        def moon(d, _):
            d.ellipse((380 * u, 40 * u, 490 * u, 150 * u), fill=g)
            d.ellipse((410 * u, 26 * u, 520 * u, 136 * u), fill=(0, 0, 0, 0))
        shapes.append(moon)
        font = ImageFont.truetype(FONT, int(60 * u), index=FONT_DEMI)
        shapes.append(lambda d, _: d.text((60 * u, 70 * u), 'z', font=font, fill=LAVENDER + (255,)))
        font2 = ImageFont.truetype(FONT, int(42 * u), index=FONT_DEMI)
        shapes.append(lambda d, _: d.text((104 * u, 34 * u), 'z', font=font2, fill=LAVENDER + (255,)))
    elif kind == 'star':
        shapes.append(lambda d, _: d.polygon(star_points(446 * u, 96 * u, 46 * u), fill=g))
        shapes.append(lambda d, _: d.polygon(star_points(70 * u, 410 * u, 22 * u), fill=VIOLET + (255,)))
    elif kind == 'note':
        def note(d, _):
            d.ellipse((410 * u, 128 * u, 456 * u, 164 * u), fill=c)
            d.rectangle((444 * u, 50 * u, 456 * u, 146 * u), fill=c)
            d.polygon([(450 * u, 50 * u), (498 * u, 70 * u), (498 * u, 96 * u), (450 * u, 76 * u)], fill=c)
        shapes.append(note)
        shapes.append(lambda d, _: d.polygon(star_points(78 * u, 108 * u, 26 * u), fill=g))
    layer = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    for fn in shapes:
        layer.alpha_composite(outlined(fn, (n, n), int(7 * u)))
    return layer


def make_sticker(frame, box, color, deco, size=512):
    """동그란 표정 스티커: 투명 바탕 · 흰 테두리 · 강조색 안쪽 테 · 부드러운 그림자 · 장식."""
    n = size * SS
    cx, cy = n / 2, n / 2 + 4 * SS
    r_photo = 200 * SS                     # 사진 원 반지름 — 그림자까지 512 안에 들어간다
    ring = 6 * SS                          # 강조색 테
    rim = 13 * SS                          # 흰 테두리
    R = r_photo + ring + rim
    canvas = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    # 그림자
    sh = Image.new('L', (n, n), 0)
    ImageDraw.Draw(sh).ellipse((cx - R, cy - R + 6 * SS, cx + R, cy + R + 6 * SS), fill=110)
    sh = sh.filter(ImageFilter.GaussianBlur(7 * SS))
    canvas.paste(Image.new('RGBA', (n, n), (10, 8, 30, 255)), (0, 0), sh)
    d = ImageDraw.Draw(canvas)
    d.ellipse((cx - R, cy - R, cx + R, cy + R), fill=WHITE + (255,))
    d.ellipse((cx - R + rim, cy - R + rim, cx + R - rim, cy + R - rim), fill=color + (255,))
    photo = frame_crop(frame, box, int(2 * r_photo)).convert('RGBA')
    mask = Image.new('L', photo.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, photo.size[0] - 1, photo.size[1] - 1), fill=255)
    canvas.paste(photo, (int(cx - r_photo), int(cy - r_photo)), mask)
    canvas.alpha_composite(decorate(deco, color, n))
    return canvas.resize((size, size), Image.LANCZOS)


def make_icon(frame, box, bg, size=1024):
    """프로필 아이콘: 색 배경(위가 조금 밝은 그라데이션 + 작은 별) 가운데 표정 컷 원 + 금색 테. 원으로 잘려도 색 띠가 남는다."""
    n = size * 2
    top = tuple(min(255, int(v * 1.12 + 14)) for v in bg)
    grad = Image.linear_gradient('L').resize((n, n))
    canvas = Image.composite(Image.new('RGBA', (n, n), bg + (255,)), Image.new('RGBA', (n, n), top + (255,)), grad)
    rnd = random.Random(sum(bg))
    d = ImageDraw.Draw(canvas)
    light = bg[0] + bg[1] + bg[2] > 360
    for _ in range(46):
        x, y = rnd.random() * n, rnd.random() * n
        r = rnd.choice([3, 4, 6, 9]) * 2
        col = (255, 255, 255, rnd.randint(70, 150)) if not light else (255, 255, 255, rnd.randint(90, 170))
        d.polygon(star_points(x, y, r, inner=0.3), fill=col)
    r_photo = int(n * 0.43)
    ring = 6 * 2
    c = n / 2
    sh = Image.new('L', (n, n), 0)
    ImageDraw.Draw(sh).ellipse((c - r_photo - ring, c - r_photo - ring + 18, c + r_photo + ring, c + r_photo + ring + 18), fill=120)
    canvas.paste(Image.new('RGBA', (n, n), (10, 8, 30, 255)), (0, 0), sh.filter(ImageFilter.GaussianBlur(22)))
    d = ImageDraw.Draw(canvas)
    d.ellipse((c - r_photo - ring, c - r_photo - ring, c + r_photo + ring, c + r_photo + ring), fill=GOLD + (255,))
    photo = frame_crop(frame, box, 2 * r_photo).convert('RGBA')
    mask = Image.new('L', photo.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, photo.size[0] - 1, photo.size[1] - 1), fill=255)
    canvas.paste(photo, (int(c - r_photo), int(c - r_photo)), mask)
    return canvas.resize((size, size), Image.LANCZOS).convert('RGB')


def build_stickers():
    out = os.path.join(PRIV, 'solumi_sticker_pack')
    made = []
    for name, frame, box, color, deco in STICKERS:
        st = make_sticker(frame, box, color, deco)
        save(st, os.path.join(out, name), 'PNG', optimize=True)
        made.append(st)
    return made


def build_icons():
    out = os.path.join(PRIV, 'solumi_icon_set')
    made = []
    for name, frame, box, bg in ICONS:
        ic = make_icon(frame, box, bg)
        save_jpg(ic, os.path.join(out, name))
        made.append(ic)
    return made


def preview_stickers(stickers):
    """스티커 8장을 두 줄로 작게(250) 흐리게 + 배지."""
    W, H = 1200, 675
    canvas = starfield((W, H), seed=31)
    rnd = random.Random(5)
    s = 250
    for i, st in enumerate(stickers):
        row, col = divmod(i, 4)
        im = st.resize((s, s), Image.LANCZOS).filter(ImageFilter.GaussianBlur(4))
        im = im.rotate(rnd.uniform(-9, 9), resample=Image.BICUBIC, expand=True)
        x = int(W / 2 + (col - 1.5) * 272 - im.size[0] / 2 + (row * 36 - 18))
        y = int(184 + row * 244 - im.size[1] / 2)
        canvas.alpha_composite(im, (x, y))
    preview_badge(canvas)
    save_jpg(canvas, os.path.join(PUB, 'solumi_sticker_pack.jpg'), quality=82)


def preview_icons(icons):
    """아이콘 6장을 원으로 작게(230) 흐리게, 위아래로 엇갈린 한 줄 + 배지."""
    W, H = 1200, 675
    canvas = starfield((W, H), seed=37)
    s = 230
    pos = [(W / 2 + (i - 2.5) * 180, 250 if i % 2 == 0 else 400) for i in range(len(icons))]
    for ic, (cx, cy) in zip(icons, pos):
        im = ic.resize((s, s), Image.LANCZOS).filter(ImageFilter.GaussianBlur(5)).convert('RGBA')
        mask = Image.new('L', (s, s), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, s - 1, s - 1), fill=255)
        im.putalpha(mask)
        sh, pad = shadow((s, s), s // 2, blur=14, alpha=160)
        canvas.alpha_composite(sh, (int(cx - s / 2 - pad), int(cy - s / 2 - pad + 10)))
        canvas.alpha_composite(im, (int(cx - s / 2), int(cy - s / 2)))
        ImageDraw.Draw(canvas).ellipse((cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2), outline=GOLD + (170,), width=2)
    preview_badge(canvas)
    save_jpg(canvas, os.path.join(PUB, 'solumi_icon_set.jpg'), quality=82)


def build_starlight():
    out = os.path.join(PRIV, 'solumi_starlight_art')
    tiles = []
    for name, raw in STARLIGHT.items():
        im = Image.open(need(os.path.join(RAW, raw))).convert('RGB')
        save_jpg(im, os.path.join(out, name))
        tiles.append(im)
    return tiles


def group_winter():
    print('wallpapers (생성 해상도 → 업스케일):')
    cuts = build_wallpapers()
    print('collection:')
    tiles, card = build_collection()
    print('previews:')
    preview_voice()
    preview_wallpaper(cuts)
    preview_collection(tiles, card)


def group_holiday():
    print('holiday wallpaper (생성 해상도 → 업스케일):')
    cuts = build_wallpapers('solumi_holiday_wallpaper', HOLIDAY)
    preview_wallpaper(cuts, 'solumi_holiday_wallpaper', seed=13)


def group_starlight():
    print('starlight art:')
    tiles = build_starlight()
    preview_fan([tiles[0], tiles[1], tiles[2]], 'solumi_starlight_art', seed=29, spread=250)


def group_stickers():
    print('stickers (표정 컷 → 512 투명 PNG):')
    preview_stickers(build_stickers())


def group_icons():
    print('profile icons (표정 컷 → 1024):')
    preview_icons(build_icons())


def group_voice_covers():
    print('voice covers:')
    for pid, raw in VOICE_COVERS.items():
        preview_voice(raw, pid)


def group_name_voice():
    """Task F1: 이름 불러 주는 보이스 표지 640x640 (_raw/name-cover.png, prompts/name-cover.txt). 판매 원본은 주문마다
    결제 뒤 Worker 가 만드는 mp3 라 여기서 만들 그림 원본은 없다."""
    print('name voice cover:')
    preview_voice('name-cover.png', 'solumi_name_voice')


GROUPS = {'winter': group_winter, 'holiday': group_holiday, 'starlight': group_starlight, 'stickers': group_stickers,
          'icons': group_icons, 'voice-covers': group_voice_covers, 'name-voice': group_name_voice}


def main(argv):
    names = argv or list(GROUPS)
    bad = [n for n in names if n not in GROUPS]
    if bad:
        sys.exit(f'unknown group {", ".join(bad)} (have: {", ".join(GROUPS)})')
    for n in names:
        GROUPS[n]()


if __name__ == '__main__':
    main(sys.argv[1:])
