part="$1"
node lab/serve.mjs /tmp/new 7901 & [ -d /tmp/base ] && (node lab/serve.mjs /tmp/base 7902 &)
sleep 1; N=http://127.0.0.1:7901 B=http://127.0.0.1:7902
case "$part" in
  measure-base) node lab/measure.mjs base=$B new=$N ;;
  desk) node lab/shots.mjs $N 1440x900 expert hyperpop all ;;
  phone) node lab/shots.mjs $N 390x844m beginner hyperpop all ;;
  phone-bp) node lab/shots.mjs $N 390x844m beginner hyperpop playlist,+blueprint ;;
  phonex) node lab/shots.mjs $N 390x844m expert hyperpop all ;;
  e2e-*) npm run build >/dev/null 2>&1; CI=1 npx playwright test --shard=${part#e2e-}/6 > /tmp/pw.log 2>&1; grep -vE "^\\s*$|KNOWN|^·|^  ✓" /tmp/pw.log | tail -130 | cut -c1-400 | sed "s/^/@@S /" ;;
  spec-*) npm run build >/dev/null 2>&1; CI=1 npx playwright test e2e/${part#spec-}.spec.ts > /tmp/pw.log 2>&1; grep -vE "^\\s*$" /tmp/pw.log | tail -110 | cut -c1-600 | sed "s/^/@@S /" ;;
  prof) npx vite build --minify false --outDir /tmp/un >/dev/null 2>&1; node lab/serve.mjs /tmp/un 7903 & sleep 1; node lab/prof.mjs http://127.0.0.1:7903 ;;
  engines) PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD= npx playwright install --with-deps webkit firefox >/dev/null 2>&1; sudo apt-get install -y pulseaudio pulseaudio-utils gstreamer1.0-pulseaudio >/dev/null 2>&1; export XDG_RUNTIME_DIR=$RUNNER_TEMP/run; mkdir -m 700 $XDG_RUNTIME_DIR; pulseaudio --daemonize --exit-idle-time=-1; pactl load-module module-null-sink; npm run build >/dev/null 2>&1; npm run test:engines > /tmp/pw.log 2>&1; grep -vE "^\\s*$" /tmp/pw.log | tail -110 | cut -c1-400 | sed "s/^/@@S /" ;;
  boot) node lab/boot.mjs $N ;;
  *) cmd="${part#*:}"; eval "$cmd" ;;
esac
