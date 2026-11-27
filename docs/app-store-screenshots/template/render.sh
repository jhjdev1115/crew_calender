#!/bin/zsh
# App Store 스크린샷 렌더링: 캡션 + 기기 프레임 → 1290x2796 PNG(알파 없음)
cd "${0:A:h}/.."
CH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
W=${W:-1290}; H=${H:-2796}
L=${L:-ko}
OUT=designed-${L}-${W}x${H}; [ $L = ko ] && OUT=designed-${W}x${H}
mkdir -p $OUT
enc() { python3 -I -c 'import sys,urllib.parse as u;print(u.quote(sys.argv[1]))' "$1"; }
render() { # 출력파일 원본스크린샷 제목 부제
  "$CH" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files \
    --force-device-scale-factor=1 --window-size=$W,$H --virtual-time-budget=2000 \
    --screenshot="$PWD/$OUT/$1" \
    "file://$PWD/template/slide.html?img=$(enc $2)&h=$(enc $3)&s=$(enc $4)&w=$W&h2=$H" >/dev/null 2>&1
  # App Store Connect가 알파 채널 PNG를 거부할 수 있어 불투명으로 다시 저장
  sips -s format jpeg "$OUT/$1" --out "$OUT/$1.jpg" >/dev/null && sips -s format png "$OUT/$1.jpg" --out "$OUT/$1" >/dev/null && rm "$OUT/$1.jpg"
}
if [ $L = en ]; then
render 01-home.png     en/02-home.png     "Your next flight<br>at a glance"     "Local time and Korea time, side by side"
render 02-calendar.png en/03-calendar.png "Your whole month<br>on one calendar" "Flights and days off, color-coded"
render 03-friends.png  en/05-friends.png  "Share your schedule<br>safely"       "Connect with an invite code and see days off together"
render 04-reviews.png  en/04-reviews.png  "Layover tips<br>from fellow crew"    "Anonymous reviews from verified crew"
else
render 01-home.png     02-home.png     "다음 비행을<br>한눈에"        "출발·도착 현지 시간과 한국 시간까지"
render 02-calendar.png 03-calendar.png "한 달 스케줄을<br>캘린더 한 장에" "비행과 휴무를 색으로 바로 구분해요"
render 03-friends.png  05-friends.png  "친구와 일정을<br>안전하게 공유"   "초대 코드로 연결하고 서로의 휴무를 확인"
render 04-reviews.png  04-reviews.png  "체류지 정보는<br>크루끼리"       "승무원 인증을 거친 익명 후기"
fi
