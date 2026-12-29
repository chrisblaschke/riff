#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cache=${CUA_CACHE:-$HOME/.cache/riff/cua}
mkdir -p "$cache"
cd "$cache"
rev=5671ee0fb0b234da88f0727da0568c432850c8d2
if ! test -d env; then
    git init env
    git -C env fetch --depth 1 https://github.com/earakely-scale/agentenv-cua-driver-bench "$rev"
    git -C env checkout --detach FETCH_HEAD
fi
test "$(git -C env rev-parse HEAD)" = "$rev"
get() { test -f "$1" || { curl -fsSL --retry 3 "$2" -o "$1.part" && mv "$1.part" "$1"; }; }
get src.tgz https://codeload.github.com/trycua/cua/tar.gz/69b459b33ca001a5e7026dee4f57da1ec02ee53f
get electron.zip https://github.com/electron/electron/releases/download/v43.8.1/electron-v43.8.1-linux-x64.zip
get node.tar.xz https://nodejs.org/dist/v22.23.4/node-v22.23.4-linux-x64.tar.xz
get chrome.zip https://storage.googleapis.com/chrome-for-testing-public/156.0.8078.4/linux64/chrome-linux64.zip
get trials.parquet https://huggingface.co/datasets/earakely-scale/CuaDriverBench-AgentEnv/resolve/main/results/trials.parquet
cp "$here"/{Dockerfile,prepare.py,bridge.py,boot.sh} .
docker build -t riff-cua-grade --target grade .
docker build -t riff-cua --target trial .
