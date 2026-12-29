cd "$(dirname "$0")/.."; HERE=$PWD
rm -rf /tmp/qq; mkdir -p /tmp/qq/code/site /tmp/qq/ext /tmp/qq/state; cd /tmp/qq/code/site
cat > index.html <<'H'
<!doctype html>
<html><head><title>T</title><style>.big{font-size:48px}.lede{font-size:18px}.cta{background:#888;color:#fff}</style></head><body style="margin:40px">
<h1 class="big">Fresh bread every morning</h1>
<p class="lede">We bake sourdough before sunrise</p>
<p class="note">Closed on Mondays</p>
<button class="cta">Order now</button> <a href="#clicked">Our story</a>
</body></html>
H
git init -q; git add .; git -c user.name=t -c user.email=t@t commit -qm x
echo 'Bun.serve({ port: 18491, hostname: "127.0.0.1", fetch: () => new Response(Bun.file("/tmp/qq/code/site/index.html")) });' > /tmp/qq/s.ts
(cd /tmp/qq && exec bun s.ts) & echo $! > /tmp/qq/s.pid
cd "$HERE"; RIFF_MAC_STATE=/tmp/qq/state PORT=18490 RIFF_PROJECTS=/tmp/qq/proj RIFF_CODE_ROOTS=/tmp/qq/code NODE_ENV=production bun server/index.ts > /tmp/qq/log 2>&1 & echo $! > /tmp/qq/r.pid; sleep 6
curl -fsS http://127.0.0.1:18490/extension.tar | tar x -C /tmp/qq/ext
python3 -c "
import json
p='/tmp/qq/ext/manifest.json';m=json.load(open(p));m['host_permissions']=m.get('host_permissions',[])+['http://127.0.0.1/*'];json.dump(m,open(p,'w'))"
