# 바이브 비디오 스튜디오

`studio/video.html`: 텍스트→영상, 이미지→영상을 한 화면에서 만드는 AI 영상 스튜디오.
`supabase/functions/video-studio`: 브라우저 대신 fal.ai 영상 모델을 호출하는 서버 함수. API 키는 서버에만 둔다.

## 1. 조사: 지크(ZCRE, zcre.co.kr) 비디오 스튜디오

2026-12-01 기준. 이 작업 환경에서는 zcre.co.kr에 직접 접속할 수 없었다. 아래 내용은 검색 결과에 노출된 공식 페이지 요약을 바탕으로 정리했다.

- **정체**: 마케터를 위한 AI 이미지·영상 제작 플랫폼.
- **메뉴**: 간편 생성, 이미지 스튜디오, 비디오 스튜디오, 캔버스, 오디오 스튜디오. 빠른 도구로 배경 제거, 고화질 변환, 프레임 보간이 있다.
- **모델**: 한국어 페이지는 이미지 4개 + 영상 12개(16개), 영문 zcre.ai는 이미지 13개 + 영상 16개(29개)로 집계가 다르다. Seedance 2.5 / 2.0, MiniMax, Google Veo 3.1, xAI Grok, Seedream, GPT Image 2 계열이 언급된다.
- **업데이트(2026년 9월)**
  - 9/9: 이미지·영상 개선, GPT Image 2.5 계열 추가
  - 9/15: 프롬프트·워크플로 개선. Seedance 2.5 프롬프트 최대 20,000자
  - 9/18: 작업 탭, 캐릭터 시트
  - 9/30: 생성한 영상 삭제 + 실행 취소
- **그 밖에**: 크레딧 기반 과금(/credits), MCP 연동 페이지(/mcp), 스레드(Threads) 중심 마케팅(link_in_bio 유입).
- **확인하지 못한 것**: 정확한 요금표, 모델별 크레딧 단가, 화면 구성 세부.

출처: zcre.co.kr/ai-models · /credits · /help · /mcp · /announcements/2026-09-{09,15,18,30} (검색 요약), brunch.co.kr/@yo100/95

## 2. 이 저장소에 만든 것 (지크와 대응)

| 지크 기능 | 바이브 비디오 스튜디오 | 상태 |
|---|---|---|
| 비디오 스튜디오: 텍스트→영상, 이미지→영상 | `studio/video.html` 두 탭 | ✅ |
| 여러 영상 모델 선택 | Seedance Pro/Lite, Kling, Hailuo, Veo (fal.ai 경유) | ✅ 모델 ID는 배포 전 확인 필요 |
| 화면비·길이·해상도 | 모델별로 가능한 값만 표시 | ✅ |
| 작업 탭(여러 작업 동시 진행) | 오른쪽 작업 목록, 5초마다 상태 갱신 | ✅ |
| 삭제 + 실행 취소 | 삭제 후 6초 안에 실행 취소 | ✅ |
| 크레딧 | 예상 비용(원/달러) 표시 + 방문자당 하루 생성 한도 | ⚠️ 결제 없음 |
| 긴 프롬프트 | 5,000자 | ✅ |
| 네거티브 프롬프트·시드 | 고급 설정 | ✅ |
| 캐릭터 시트, 캔버스, 오디오·이미지 스튜디오, 배경 제거·업스케일 | — | ❌ 다음 단계 |
| 회원가입·결제 | — | ❌ 다음 단계 |

## 3. 켜는 방법

1. fal.ai에서 API 키를 발급한다.
2. `supabase/functions/video-studio/index.ts`의 `MODELS`에 있는 엔드포인트 ID를 https://fal.ai/models 에서 하나씩 확인한다. 최신 Seedance 2.x / Veo 3.1 등으로 바꿀 수 있다. 바꾸면 `studio/video.html`의 기본 `MODELS`도 같게 맞춘다. 페이지는 서버 목록을 우선 쓴다.
3. 배포한다.
   ```bash
   supabase secrets set FAL_KEY=발급받은키
   supabase secrets set STUDIO_DAILY_LIMIT=10   # 선택
   supabase functions deploy video-studio
   ```
4. https://aiaijungle.github.io/vibe-ebook/studio/video.html 을 연다. 로컬에서는 `python3 -m http.server 8000`으로 띄운 뒤 `http://localhost:8000/studio/video.html`을 연다.

## 4. 주의

- 하루 한도는 함수 인스턴스 메모리 기준이다. 정확한 과금을 하려면 Supabase 테이블 + 로그인(크레딧 잔액)으로 옮겨야 한다.
- fal 결과 영상 URL은 일정 기간 뒤 만료될 수 있다. 오래 보관하려면 Supabase Storage로 복사해야 한다.
- 지크의 이름·로고·문구는 쓰지 않았다. 기능만 참고했다.
