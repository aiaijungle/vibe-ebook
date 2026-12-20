#!/usr/bin/env python3
"""'일부만 고쳐 줘' 결과 검수: 원본과 수정본을 비교해 바꾸기로 한 구간 밖이 그대로인지 숫자로 확인한다.

예) 15초 광고에서 첫 장면(0~3초) 조명만 바꾼 경우
  python3 ops/tools/edit_preserve_check.py 원본.mp4 수정본.mp4 --edit 0:3 --label 300,900,480,320

확인 항목 (모두 통과해야 exit 0)
  - 길이: 두 영상 길이 차이 0.1초 이하
  - 나머지 구간 화면: 바꾼 구간(앞뒤 0.2초 여유) 밖 프레임 PSNR 평균 >= 40dB, 최저 >= 35dB
    (재인코딩만 한 영상은 약 50dB, 밝기만 살짝 바꿔도 20~30dB로 떨어진다)
  - 바꾼 구간: PSNR 평균 < 45dB (아무것도 안 바뀌었으면 '변경 없음'으로 실패)
  - 음원: 두 음원의 상관계수 >= 0.99, 원본에 소리가 있는데 수정본이 무음이면 실패
  - 라벨(선택): 지정한 사각형(원본 픽셀 기준). 나머지 구간은 PSNR >= 40dB.
    바꾼 구간은 조명이 바뀌는 게 정상이라 밝기에 둔한 SSIM으로 모양만 본다:
    0.6 미만이면 실패(라벨이 사라지거나 바뀜), 0.6~0.9는 '사람 확인 필요'
  - 컷 위치: 바꾼 구간 안의 장면 전환 시각을 원본과 비교해 0.2초 넘게 밀리거나 컷 수가 다르면 '사람 확인 필요'
    (Muse 조명 수정 실험에서 2.5초 컷이 2.0초로 당겨졌다. 구간 안이라 화면 점수로는 못 잡는다)
  SSIM만 쓰면 밝기 변화를 거의 못 잡는다(전체를 밝게 해도 0.987로 통과했다). 그래서 PSNR로 바꿨다.
생성·업로드·과금 없음. ffmpeg와 numpy만 쓴다.
"""
import argparse, json, os, subprocess, sys, tempfile

import numpy as np

FPS = 30


def probe(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration',
                          '-of', 'json', path], capture_output=True, text=True, check=True).stdout
    d = json.loads(out)
    s = d['streams'][0]
    return int(s['width']), int(s['height']), float(d['format']['duration'])


def frames(a, b, w, h, crop=None, kind='psnr'):
    """프레임별 PSNR(평균, dB) 또는 SSIM(All). 두 영상을 같은 크기·30fps로 맞춘 뒤 비교한다."""
    pre = f'scale={w}:{h},fps={FPS},format=yuv420p'
    if crop:
        x, y, cw, ch = crop
        pre += f',crop={cw}:{ch}:{x}:{y}'
    with tempfile.TemporaryDirectory() as td:
        stats = os.path.join(td, 's.log')
        subprocess.run(['ffmpeg', '-v', 'error', '-i', a, '-i', b, '-filter_complex',
                        f'[0:v]{pre}[x];[1:v]{pre}[y];[x][y]{kind}=stats_file={stats}', '-f', 'null', '-'], check=True)
        key = 'psnr_avg:' if kind == 'psnr' else 'All:'
        vals = []
        for line in open(stats):
            for tok in line.split():
                if tok.startswith(key):
                    t = tok[len(key):]
                    vals.append(99.0 if t == 'inf' else min(99.0, float(t)))
    return np.array(vals)


def cuts(path, t0, t1, thr=0.3):
    """장면 전환 시각(초) 중 t0~t1 안의 것."""
    r = subprocess.run(['ffmpeg', '-i', path, '-vf', f"select='gt(scene,{thr})',showinfo", '-f', 'null', '-'],
                       capture_output=True, text=True)
    out = []
    for tok in r.stderr.split():
        if tok.startswith('pts_time:'):
            t = float(tok[9:])
            if t0 <= t <= t1:
                out.append(round(t, 2))
    return out


def audio(path):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], capture_output=True)
    if r.returncode != 0 or not r.stdout:
        return np.zeros(0)
    return np.frombuffer(r.stdout, dtype=np.int16).astype(np.float64)


def seg(vals, t0, t1):
    i0, i1 = max(0, int(round(t0 * FPS))), min(len(vals), int(round(t1 * FPS)))
    return vals[i0:i1] if i1 > i0 else np.zeros(0)


def stat(v):
    return None if not len(v) else {'mean': round(float(v.mean()), 4), 'min': round(float(v.min()), 4), 'frames': int(len(v))}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('original'); ap.add_argument('edited')
    ap.add_argument('--edit', required=True, help='바꾸기로 한 구간 초 단위 시작:끝 (예: 0:3)')
    ap.add_argument('--label', help='라벨 사각형 x,y,w,h (원본 픽셀 기준)')
    ap.add_argument('--margin', type=float, default=0.2, help='구간 경계 여유(초)')
    a = ap.parse_args(argv)
    e0, e1 = (float(x) for x in a.edit.split(':'))
    w, h, d0 = probe(a.original)
    _, _, d1 = probe(a.edited)
    w, h = w - w % 2, h - h % 2
    fails, review = [], []
    rep = {'durations': [round(d0, 3), round(d1, 3)], 'edit': [e0, e1]}
    if abs(d0 - d1) > 0.1:
        fails.append(f'length differs: {d0:.2f}s vs {d1:.2f}s')

    v = frames(a.original, a.edited, w, h)
    inside = seg(v, e0, e1)
    outside = np.concatenate([seg(v, 0, e0 - a.margin), seg(v, e1 + a.margin, len(v) / FPS)])
    rep['psnr_edited'], rep['psnr_rest'] = stat(inside), stat(outside)
    if len(outside) and (outside.mean() < 40 or outside.min() < 35):
        fails.append('outside the edited range the picture changed (PSNR mean %.1f dB, min %.1f dB)' % (outside.mean(), outside.min()))
    if len(inside) and inside.mean() >= 45:
        fails.append('the edited range did not change (PSNR %.1f dB)' % inside.mean())

    c0, c1 = cuts(a.original, e0, e1), cuts(a.edited, e0, e1)
    rep['cuts_in_edit'] = {'original': c0, 'edited': c1}
    if len(c0) != len(c1):
        review.append('number of cuts in the edited range changed (%s -> %s): check by eye' % (c0, c1))
    elif any(abs(x - y) > 0.2 for x, y in zip(c0, c1)):
        review.append('cut timing moved in the edited range (%s -> %s): check by eye' % (c0, c1))

    s0, s1 = audio(a.original), audio(a.edited)
    if len(s0) and np.abs(s0).max() > 50:
        n = min(len(s0), len(s1))
        if not n or np.abs(s1[:n]).max() <= 50:
            fails.append('original has sound but the edit is silent'); rep['audio_corr'] = None
        else:
            c = float(np.corrcoef(s0[:n], s1[:n])[0, 1]); rep['audio_corr'] = round(c, 4)
            if c < 0.99:
                fails.append('audio changed (correlation %.3f)' % c)
    else:
        rep['audio_corr'] = 'no sound in original'

    if a.label:
        x, y, cw, ch = (int(t) for t in a.label.split(','))
        box = (x, y, cw - cw % 2, ch - ch % 2)
        lp = frames(a.original, a.edited, w, h, crop=box)
        ls = frames(a.original, a.edited, w, h, crop=box, kind='ssim')
        li = seg(ls, e0, e1)
        lo = np.concatenate([seg(lp, 0, e0 - a.margin), seg(lp, e1 + a.margin, len(lp) / FPS)])
        rep['label_edited_ssim'], rep['label_rest_psnr'] = stat(li), stat(lo)
        if len(lo) and lo.mean() < 40:
            fails.append('label changed outside the edited range (PSNR %.1f dB)' % lo.mean())
        if len(li) and li.min() < 0.6:
            fails.append('label lost in the edited range (SSIM min %.3f)' % li.min())
        elif len(li) and li.min() < 0.9:
            review.append('label in the edited range changed with the lighting (SSIM min %.3f): check by eye' % li.min())

    rep['fail'], rep['review'] = fails, review
    rep['result'] = 'FAIL' if fails else ('REVIEW' if review else 'PASS')
    print(json.dumps(rep, ensure_ascii=False, indent=1))
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
