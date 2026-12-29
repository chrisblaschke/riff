set -eu
exec 3>&1
exec >&2
Xvfb :99 -screen 0 1920x1080x24 -nolisten tcp &
until xdotool getdisplaygeometry 2>/dev/null; do sleep .05; done
xfwm4 --compositor=off &
until wmctrl -m 2>/dev/null | grep -q Xfwm; do sleep .05; done
python3 sentinel.py &
sentinel=$!
until grep -q '"start"' "$HOME/.bench-sentinel/sentinel.jsonl" 2>/dev/null; do sleep .05; done
case $1 in
    cdb-*)
        python3 -c 'import sys,bench_app as b
b.TASK=b.HERE/sys.argv[1]
b.build_workspace()
command=b._command
def accessible(*args):
    argv=command(*args)
    if b.Path(argv[0]).name in ("chrome","electron"): argv.append("--force-renderer-accessibility")
    return argv
b._command=accessible
place=b._place
def ready(windows):
    place(windows)
    b.Path("/tmp/ready").touch()
b._place=ready
b.launch()' "$1" &
        until test -f /tmp/ready; do sleep .1; done ;;
    *)
        mkdir "$HOME/.benchlab"
        HOME=$(mktemp -d) python3 benchlab/linux/benchlab.py --mode "$1" --seed "$2" \
          --state /home/user/.benchlab/state.json --events /home/user/.benchlab/events.jsonl &
        wid=$(xdotool search --sync --onlyvisible --pid "$!" --class '^BenchLab$' | head -1)
        xdotool windowmove "$wid" 60 80 windowactivate "$wid" ;;
esac
sleep .4
exec python3 -u bridge.py "$sentinel" >&3
