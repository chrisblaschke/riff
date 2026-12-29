"""Assemble AgentEnv's pinned pack offline, skipping downloads of individual files."""
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, "/env/tools")
import taskpack

lock = taskpack.read_lock()
subprocess.run(["tar", "xzf", "/tmp/src.tgz", "-C", "/tmp", f"cua-{lock.commit}/libs/cua-driver-bench"], check=True)
pack = taskpack.TARGET
for source, name in lock.include:
    src, dst = Path("/tmp", "cua-" + lock.commit, source), pack / name
    dst.parent.mkdir(parents=True, exist_ok=True)
    (shutil.copytree if src.is_dir() else shutil.copy)(src, dst)
taskpack.verify(lock)

# Leave evaluators out of the desktop. Remove only the deployment glue from the launchers.
for task in ("benchlab", *taskpack.TASKS):
    app = taskpack.ENVS / task
    for item in json.loads((app / "files.json").read_text())["files"]:
        path = item["path"]
        src = (pack if task == "benchlab" else pack / taskpack.TASK_DIR / task) / path
        assert hashlib.sha256(src.read_bytes()).hexdigest() == item["sha256"]
        dst = Path(task, path)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(src, dst)

sentinel = (taskpack.ENVS / "bench-sentinel/sentinel.py").read_text()
Path("sentinel.py").write_text(sentinel.replace("from app import BenchSentinel", "").replace(
    "BenchSentinel().settings.condition", '"foreground"'))
app = taskpack.ENVS / "cdb-s04"
source = (app / "bench_app.py").read_text()
for start, end in [("from agentenv_protocol", "if sys.platform"), ("def install(", "def build_workspace")]:
    source = source[:source.index(start)] + source[source.index(end):]
Path("bench_app.py").write_text(source)
shutil.copy(app / "devtools_hook.js", ".")
import bench_app as bench
runtime = bench.RUNTIME
runtime.mkdir()
for archive, dest, digest in [
    ("electron.zip", "electron-amd64.zip", bench.ELECTRON_SHA256["amd64"]),
    ("node.tar.xz", "node-amd64.tar.xz", bench.NODE_SHA256["amd64"]),
    ("chrome.zip", "chromium-amd64.zip", bench.CHROMIUM_ARCHIVES["amd64"][1]),
]:
    src = Path("/tmp", archive)
    assert hashlib.sha256(src.read_bytes()).hexdigest() == digest
    src.rename(runtime / dest)
subprocess.run(["sh", app / "install.sh"], check=True)
bench.install_browser(runtime, bench.POLICY_DIR)
