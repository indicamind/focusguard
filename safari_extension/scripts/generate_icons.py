#!/usr/bin/env python3
"""
Generate PNG icons for FocusGuard Safari Extension.
Uses pure Python standard library (struct + zlib) with supersampling for smooth antialiasing.
"""
import math
import os
import struct
import zlib

def draw_shield_clock(size, supersample=3):
    ss_size = size * supersample
    img = bytearray(ss_size * ss_size * 4)
    cx = ss_size / 2.0
    cy = ss_size / 2.0
    scale = ss_size * 0.44

    for y in range(ss_size):
        for x in range(ss_size):
            idx = (y * ss_size + x) * 4
            nx = (x + 0.5 - cx) / scale
            ny = (y + 0.5 - cy) / scale
            
            # Distance from center
            dist = math.sqrt(nx * nx + ny * ny)

            # Shield shape formula
            in_shield = False
            if -0.88 <= ny <= 0.95 and abs(nx) <= 0.88:
                if ny < 0.05:
                    # Top rounded corners
                    corner_r = 0.25
                    rx = abs(nx) - (0.85 - corner_r)
                    ry = -ny - (0.85 - corner_r)
                    if rx > 0 and ry > 0:
                        in_shield = (rx * rx + ry * ry) <= (corner_r * corner_r)
                    else:
                        in_shield = True
                else:
                    # Bottom tapering curve to shield tip
                    t = (ny - 0.05) / 0.90
                    cur_w = 0.85 * (1.0 - math.pow(t, 1.45))
                    in_shield = abs(nx) <= max(0.0, cur_w)

            if in_shield:
                # Vertical gradient: Deep Blue (#2563EB) to Indigo/Violet (#4F46E5)
                norm_y = (ny + 0.88) / 1.83
                r = int(37 * (1.0 - norm_y) + 79 * norm_y)
                g = int(99 * (1.0 - norm_y) + 70 * norm_y)
                b = int(235 * (1.0 - norm_y) + 229 * norm_y)
                a = 255

                # Inner Shield Border Highlight (subtle rim)
                # Outer shield distance estimate
                if ny < -0.80 or abs(nx) > 0.80:
                    r = min(255, r + 40)
                    g = min(255, g + 40)
                    b = min(255, b + 40)

                # Clock Face
                clock_cy = -0.05
                cr = math.sqrt(nx * nx + (ny - clock_cy) * (ny - clock_cy))

                # Clock Ring (white outer ring)
                ring_radius = 0.45
                ring_thickness = 0.07
                if abs(cr - ring_radius) < (ring_thickness / 2.0):
                    r, g, b = 255, 255, 255
                elif cr < ring_radius - (ring_thickness / 2.0):
                    # Clock dial interior - slightly darker/vibrant blue
                    r = max(0, r - 25)
                    g = max(0, g - 25)
                    b = min(255, b + 20)

                    # Center pinion
                    if cr < 0.08:
                        r, g, b = 255, 255, 255

                    # Hour hand (pointing to ~10 o'clock: angle ~ 150 deg)
                    # Minute hand (pointing to ~2 o'clock: angle ~ 30 deg)
                    angle_min = math.radians(45)
                    angle_hr = math.radians(135)
                    
                    dx = nx
                    dy = -(ny - clock_cy) # standard math coords (up is positive)

                    # Project onto minute hand
                    min_len = 0.30
                    min_proj = dx * math.sin(angle_min) + dy * math.cos(angle_min)
                    min_perp = abs(-dx * math.cos(angle_min) + dy * math.sin(angle_min))
                    if 0 <= min_proj <= min_len and min_perp < 0.045:
                        r, g, b = 255, 255, 255

                    # Project onto hour hand
                    hr_len = 0.20
                    hr_proj = dx * math.sin(angle_hr) + dy * math.cos(angle_hr)
                    hr_perp = abs(-dx * math.cos(angle_hr) + dy * math.sin(angle_hr))
                    if 0 <= hr_proj <= hr_len and hr_perp < 0.05:
                        r, g, b = 255, 255, 255

                img[idx] = r
                img[idx + 1] = g
                img[idx + 2] = b
                img[idx + 3] = a
            else:
                img[idx] = 0
                img[idx + 1] = 0
                img[idx + 2] = 0
                img[idx + 3] = 0

    # Downsample using box filter
    final_img = bytearray(size * size * 4)
    samples = supersample * supersample
    for y in range(size):
        for x in range(size):
            r_acc, g_acc, b_acc, a_acc = 0, 0, 0, 0
            for sy in range(supersample):
                for sx in range(supersample):
                    orig_y = y * supersample + sy
                    orig_x = x * supersample + sx
                    s_idx = (orig_y * ss_size + orig_x) * 4
                    r_acc += img[s_idx]
                    g_acc += img[s_idx + 1]
                    b_acc += img[s_idx + 2]
                    a_acc += img[s_idx + 3]
            
            f_idx = (y * size + x) * 4
            final_img[f_idx] = r_acc // samples
            final_img[f_idx + 1] = g_acc // samples
            final_img[f_idx + 2] = b_acc // samples
            final_img[f_idx + 3] = a_acc // samples

    # Encode to PNG
    raw = bytearray()
    for row in range(size):
        raw.append(0) # filter byte: none
        raw.extend(final_img[row * size * 4 : (row + 1) * size * 4])

    compressed = zlib.compress(bytes(raw), level=9)
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', compressed)
    png += chunk(b'IEND', b'')
    return png

def create_svg():
    return '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="shieldGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#2563EB" />
      <stop offset="100%" stop-color="#4F46E5" />
    </linearGradient>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%">
      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-opacity="0.2"/>
    </filter>
  </defs>
  <!-- Shield shape -->
  <path d="M 64,12 C 96,12 110,22 110,48 C 110,88 78,114 64,122 C 50,114 18,88 18,48 C 18,22 32,12 64,12 Z" 
        fill="url(#shieldGrad)" filter="url(#shadow)" />
  <!-- Clock Outer Ring -->
  <circle cx="64" cy="58" r="30" fill="none" stroke="#FFFFFF" stroke-width="5" />
  <!-- Clock Center Pin -->
  <circle cx="64" cy="58" r="4" fill="#FFFFFF" />
  <!-- Minute Hand (points to ~2 o'clock) -->
  <line x1="64" y1="58" x2="80" y2="42" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" />
  <!-- Hour Hand (points to ~10 o'clock) -->
  <line x1="64" y1="58" x2="52" y2="46" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" />
</svg>
'''

def main():
    icons_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'icons'))
    os.makedirs(icons_dir, exist_ok=True)
    
    # Save SVG
    with open(os.path.join(icons_dir, 'icon.svg'), 'w', encoding='utf-8') as f:
        f.write(create_svg())
    print("Saved icon.svg")

    sizes = [16, 32, 48, 64, 128]
    for s in sizes:
        png_data = draw_shield_clock(s, supersample=3 if s <= 64 else 2)
        target = os.path.join(icons_dir, f'icon-{s}.png')
        with open(target, 'wb') as f:
            f.write(png_data)
        print(f"Generated {target} ({s}x{s})")

if __name__ == '__main__':
    main()
