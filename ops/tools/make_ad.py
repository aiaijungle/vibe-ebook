#!/usr/bin/env python3
"""크레딧 0원 광고 시안: 사용권이 확인된 제품 사진 1~3장 + 자막 3줄 → 15초 9:16 MP4 (ffmpeg만 사용).

영상 생성(FAL)이 막혀도 '고객이 돈을 낼 만한 광고인가'를 먼저 검증하기 위한 도구.
사용권이 확인된 이미지만 넣는다. AI 생성 장면이 없으면 라벨 기본값은 'Ad sample'.

예:
  python3 ops/tools/make_ad.py --images a.jpg b.jpg c.jpg \
    --lines "One ounce." "One less thing to repack." "See the travel size" \
    --out sample.mp4 [--label "AI-generated ad sample"] [--music bg.mp3]
"""
import argparse, os, subprocess, sys, tempfile

W, H, FPS = 1080, 1920, 30
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def esc(t: str) -> str:
    # drawtext 특수문자 이스케이프
    return t.replace("\\", "\\\\").replace(":", "\\:").replace("'", "’").replace("%", "\\%")


def build(images, lines, out, label, total=15.0, music=None):
    if not 1 <= len(images) <= 3:
        sys.exit("images: 1~3장")
    if len(lines) != 3:
        sys.exit("lines: 정확히 3줄 (후크 / 제품 / CTA)")
    for p in images:
        if not os.path.isfile(p):
            sys.exit(f"없는 파일: {p}")
    seg = total / len(images)
    frames = int(seg * FPS)
    inputs, chains = [], []
    for i, p in enumerate(images):
        inputs += ["-loop", "1", "-t", f"{seg:.3f}", "-i", p]
        # 9:16에 맞춰 채우고 천천히 확대 (Ken Burns)
        chains.append(
            f"[{i}:v]scale={W*2}:{H*2}:force_original_aspect_ratio=increase,crop={W*2}:{H*2},"
            f"zoompan=z='min(zoom+0.0008,1.12)':d={frames}:s={W}x{H}:fps={FPS},setsar=1[v{i}]")
    concat = "".join(f"[v{i}]" for i in range(len(images))) + f"concat=n={len(images)}:v=1:a=0[base]"
    # 자막: 0-2초 후크, 2-10초 제품, 10-15초 CTA (한 줄 6단어 이하 권장)
    t = [(0, 2.5), (2.5, 10), (10, total)]
    box = "box=1:boxcolor=0x00000073:boxborderw=24"
    draws = [
        f"drawtext=fontfile={FONT}:text='{esc(s)}':fontsize=64:fontcolor=white:{box}:"
        f"x=(w-text_w)/2:y=h*0.70:enable='between(t,{a},{b})'"
        for s, (a, b) in zip(lines, t)]
    draws.append(f"drawtext=fontfile={FONT}:text='{esc(label)}':fontsize=34:fontcolor=0xFFFFFFE6:"
                 f"box=1:boxcolor=0x00000080:boxborderw=10:x=(w-text_w)/2:y=h-90")
    vf = ";".join(chains + [concat, "[base]" + ",".join(draws) + "[out]"])
    cmd = ["ffmpeg", "-y", "-loglevel", "error", *inputs]
    if music:
        cmd += ["-i", music]
    cmd += ["-filter_complex", vf, "-map", "[out]"]
    if music:
        cmd += ["-map", f"{len(images)}:a", "-c:a", "aac", "-shortest"]
    cmd += ["-t", str(total), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(FPS), "-movflags", "+faststart", out]
    subprocess.run(cmd, check=True)
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", nargs="+", required=True)
    ap.add_argument("--lines", nargs=3, required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--label", default="Ad sample")
    ap.add_argument("--music")
    a = ap.parse_args()
    print(build(a.images, a.lines, a.out, a.label, music=a.music))
