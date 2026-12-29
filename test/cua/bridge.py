"""The only interface between Riff and the VM: see/look/do, on the real foreground GUI."""
import base64
import io
import json
import math
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

import pyatspi as ax
from PIL import ImageGrab
from Xlib import X, display
from Xlib.ext import xtest

d = display.Display()
root = d.screen().root
desktop = ax.Registry.getDesktop(0)
pictures, ids, controls = {}, {}, {}
inputs = []
roles = {
    "text": "textField", "entry": "textField", "paragraph": "staticText", "label": "staticText",
    "static": "staticText", "push button": "button", "toggle button": "button", "button": "button",
    "radio button": "radioButton", "check box": "checkBox", "link": "link", "image": "image",
    "combo box": "popUpButton", "menu item": "menuItem", "spin button": "incrementor",
    "list item": "row", "table cell": "cell", "page tab": "radioButton", "slider": "slider",
}


def prop(w, key):
    value = w.get_full_property(d.intern_atom(key), X.AnyPropertyType)
    return value.value if value else []


def active():
    return next(iter(prop(root, "_NET_ACTIVE_WINDOW")), 0)


def windows():
    for wid in prop(root, "_NET_CLIENT_LIST_STACKING")[::-1]:
        w = d.create_resource_object("window", wid)
        cls = (w.get_wm_class() or [""])[-1]
        if cls.lower() == "benchsentinel":
            continue
        title = bytes(prop(w, "_NET_WM_NAME")).decode(errors="replace") or w.get_wm_name() or ""
        app = {"libreoffice-calc": "LibreOffice Calc", "BenchChromium": "Google Chrome"}.get(cls, cls)
        if "-" in cls and cls == cls.lower() and not cls.startswith("libreoffice"):
            app = title or cls
        geom, pos = w.get_geometry(), root.translate_coords(w, 0, 0)
        yield dict(id=wid, pid=next(iter(prop(w, "_NET_WM_PID")), 0), app=app, title=title,
                   frame=[pos.x, pos.y, geom.width, geom.height], onScreen=w.get_attributes().map_state == X.IsViewable)


def quote(s):
    return '"' + s[:120].replace("\n", "⏎") + ("…" if len(s) > 120 else "") + '"'


def box(o):
    return tuple(o.queryComponent().getExtents(ax.DESKTOP_COORDS))


def see():
    start = time.monotonic()
    wid = active()
    window = next((w for w in windows() if w["id"] == wid), None)
    lines = []
    queue = []
    if window:
        for app in desktop:
            if app and app.get_process_id() == window["pid"]:
                queue = [w for w in app if w and w.getState().contains(ax.STATE_SHOWING)
                         and (w.name == window["title"] or w.getState().contains(ax.STATE_ACTIVE))]
                break
    # Only the visible part of the active window, never tooltips or help from hidden attributes.
    for o in queue:
        if time.monotonic() - start > .12 or len(lines) >= 400:
            break
        try:
            state = o.getState().contains
            if not state(ax.STATE_SHOWING):
                continue
            kind = o.getRoleName()
            if kind in ("password text", "tool tip"):
                continue
            role = roles.get(kind)
            if role:
                x, y, width, height = box(o)
                if width <= 0 or height <= 0 or x + width <= 0 or y + height <= 0 or x >= 1920 or y >= 1080:
                    continue
                name, value = o.name or "", ""
                if kind in ("text", "entry", "paragraph", "table cell", "spin button") and "Text" in o.get_interfaces():
                    value = o.queryText().getText(0, 512) or ""
                if kind == "combo box" and "Selection" in o.get_interfaces():
                    selection = o.querySelection()
                    if selection.nSelectedChildren:
                        value = selection.getSelectedChild(0).name or ""
                if role == "staticText" and not name:
                    name = value
                if name or value or role not in ("row", "cell", "staticText", "image"):
                    key = ids.setdefault((wid, o.path), f"k{len(ids)+1}")
                    controls[key] = (wid, o, name, role, o.name or "")
                    line = key + " " + role + (" " + quote(name) if name else "")
                    if value and value != name:
                        line += " =" + quote(value)
                    line += f" [{x},{y} {width}x{height}]"
                    if not state(ax.STATE_ENABLED):
                        line += " off"
                    if state(ax.STATE_FOCUSED):
                        line += " focused"
                    if state(ax.STATE_SELECTED) or state(ax.STATE_CHECKED):
                        line += " selected"
                    if line not in lines:
                        lines.append(line)
                    if role not in ("row", "cell", "popUpButton"):
                        continue
            queue.extend(o[i] for i in range(min(400, o.childCount)))
        except Exception as e:
            print("AX:", e, file=sys.stderr)
    return dict(window=window, controls=lines, count=len(lines), readMs=round((time.monotonic()-start)*1000))


def look():
    pic = f"p{len(pictures)+1}"
    pictures[pic] = time.monotonic()
    ptr = root.query_pointer()
    buf = io.BytesIO()
    ImageGrab.grab().resize((1600, 900)).save(buf, "JPEG", quality=60)
    return dict(pictures=[dict(picture=pic, width=1600, height=900, display=1,
                               pointerInPicture=[int(ptr.root_x/1.2), int(ptr.root_y/1.2)],
                               jpeg=base64.b64encode(buf.getvalue()).decode())])


def norm(s):
    return re.sub(r"\s+", "", s).casefold()


def point(target):
    if isinstance(target, dict) and "picture" in target:
        if time.monotonic() - pictures.get(target["picture"], -100) > 30:
            raise ValueError("Use a fresh picture.")
        x, y = round(1.2*target["x"]), round(1.2*target["y"])
        if not (0 <= x < 1920 and 0 <= y < 1080):
            raise ValueError("Outside the picture.")
        return x, y
    if isinstance(target, dict):
        for _ in range(8):
            names = {line.split()[0]: line for line in see()["controls"]
                     if not target.get("role") or norm(target["role"]) == norm(line.split()[1])}
            query = norm(target["find"])
            matches = [k for k in names if norm(controls[k][2]) == query]
            if not matches:
                matches = [k for k, line in names.items() if query in norm(line)]
            if matches:
                break
            time.sleep(.08)
        if len(matches) != 1:
            raise ValueError("No unique matching control.")
        target = matches[0]
    if target not in controls:
        raise ValueError("That control is gone.")
    wid, o, name, role, said = controls[target]
    if active() != wid or not o.getState().contains(ax.STATE_SHOWING) or (o.name or "") != said:
        raise ValueError("Control changed since the last look.")
    x, y, w, h = box(o)
    cx, cy = x+w//2, y+h//2
    if role == "button":
        # GTK hit testing can return the covered button. Never click through a
        # smaller button at its centre, even if the overlay appeared mid-plan.
        for line in see()["controls"]:
            other = line.split()[0]
            if other == target or controls[other][3] != role:
                continue
            ox, oy, ow, oh = box(controls[other][1])
            if ow*oh < w*h and ox <= cx < ox+ow and oy <= cy < oy+oh:
                raise ValueError(f"Something else covers {target} in that window.")
        if active() != wid:
            raise ValueError("Control changed since the last look.")
    return cx, cy


def move(x, y):
    xtest.fake_input(d, X.MotionNotify, x=x, y=y)
    d.sync()


def button(n, down=True):
    if down:
        inputs.append(time.time_ns()//1000000)
    xtest.fake_input(d, X.ButtonPress if down else X.ButtonRelease, n)
    d.sync()


def click(n=1):
    button(n)
    time.sleep(.018)
    button(n, False)


def key(chord, command="key"):
    mapping = dict(cmd="ctrl", command="ctrl", control="ctrl", option="alt", opt="alt", enter="Return",
                   delete="BackSpace", forwarddelete="Delete", backspace="BackSpace", esc="Escape",
                   escape="Escape", pageup="Prior", pagedown="Next", plus="plus", minus="minus")
    parts = [s.lower().removeprefix("arrow") for s in chord.split("+")]
    if not all(re.fullmatch(r"[a-z0-9_]+", p) for p in parts):
        raise ValueError("Invalid key.")
    keys = [mapping.get(p, p.title() if p in ("return","up","down","left","right","tab","home","end") or
                        re.fullmatch("f[0-9]+", p) else p) for p in parts]
    inputs.append(time.time_ns()//1000000)
    subprocess.run(["xdotool", command, "--delay", "16", "+".join(keys)], check=True)


def step(s):
    act = s["act"]
    if s.get("app") or s.get("window") or act in ("open", "switch"):
        matches = [w for w in windows() if (w["id"] == s["window"] if s.get("window") else
                   s.get("app") and norm(s["app"]) in (norm(w["app"]), norm(w["title"])))]
        if not matches:
            raise ValueError("No app match in running windows.")
        if matches[0]["id"] != active():
            subprocess.run(["xdotool", "windowactivate", "--sync", str(matches[0]["id"])], check=True)
            time.sleep(.08)
        if act in ("switch", "open"):
            return
    if act == "drag":
        x, y = point(s.get("from", s.get("on")))
        tx, ty = point(s["to"])
        move(x, y)
        button(1)
        time.sleep(.08)
        for i in range(1, 21):
            move(round(x+(tx-x)*i/20), round(y+(ty-y)*i/20))
            time.sleep(.015)
        time.sleep(.06)
        button(1, False)
    elif act == "keys":
        key(s["keys"])
    elif act == "menu":
        for i, name in enumerate(s["path"]):
            if i == 0:
                key("alt+" + name[0])
            else:
                time.sleep(.08)
                move(*point(dict(find=name, role="menuItem")))
                click()
    else:
        if "on" in s:
            x, y = point(s["on"])
            if act == "hover":
                move(max(0, x-3), max(0, y-2))
            move(x, y)
        elif act == "scroll": # the wheel goes to whatever is under the pointer
            x, y, width, height = next(w for w in windows() if w["id"] == active())["frame"]
            move(x + width//2, y + height//2)
        if act == "hover":
            time.sleep(.65)
        elif act == "scroll":
            for n, delta in enumerate(s["by"]):
                for _ in range(math.ceil(abs(delta)/60)):
                    click((7 if delta > 0 else 6) if not n else (5 if delta > 0 else 4))
        elif act == "type":
            if "on" in s:
                click()
                time.sleep(.04)
            if s.get("replace"):
                key("ctrl+a")
            if re.fullmatch(r"[ -~]{1,40}", s["text"]):
                inputs.append(time.time_ns()//1000000)
                subprocess.run(["xdotool", "type", "--delay", "2", "--", s["text"]], check=True)
            elif s["text"]:
                subprocess.run(["xclip", "-selection", "clipboard"], input=s["text"].encode(),
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
                key("ctrl+v")
            elif s.get("replace"):
                key("BackSpace")
        elif act in ("click", "press", "right", "double") and "on" in s:
            if s.get("keys"):
                key(s["keys"], "keydown")
            click(3 if act == "right" else 1)
            if act == "double":
                time.sleep(.06)
                click()
            if s.get("keys"):
                key(s["keys"], "keyup")
        else:
            raise ValueError("No usable target.")


def do(steps):
    outcomes = []
    for i, s in enumerate(steps):
        out = dict(step=i, status="done")
        outcomes.append(out)
        # Hands.swift: real hover always needs explicit consent to borrow the pointer.
        # X11 has no AXShowAlternateUI; Control.run does not automatically retry.
        if s["act"] == "hover" and s.get("front") is not True:
            out.update(status="failed", needsFront=True, why='Hovering here needs the real pointer. Allow "front" to borrow it.')
            break
        try:
            for _ in range(s.get("count", 1)):
                step(s)
                time.sleep(.075)
        except Exception as e:
            out.update(status="failed", why=str(e)[:200])
            break
    return dict(outcomes=outcomes, status=outcomes[-1]["status"], left=len(steps)-len(outcomes))


def sentinel(event):
    os.kill(int(sys.argv[1]), signal.SIGUSR2)
    log = Path.home()/".bench-sentinel/sentinel.jsonl"
    for _ in range(100):
        if f'"ev": "{event}"' in log.read_text():
            return {}
        time.sleep(.02)
    raise RuntimeError("Sentinel did not " + event)


for line in sys.stdin:
    try:
        req = json.loads(line)
        inputs.clear()
        msg = req["message"]
        if msg == "arm":
            result = sentinel("armed")
        elif msg == "disarm":
            result = sentinel("disarmed")
            os.kill(int(sys.argv[1]), signal.SIGSTOP)  # stop sampling before archiving the complete log
        elif msg == "see":
            result = see()
        elif msg == "look":
            result = look()
        elif msg == "windows":
            result = dict(windows=list(windows()))
        elif msg == "do":
            result = do(req["steps"])
        else:
            raise ValueError(msg)
        print("RIFF " + json.dumps(dict(result=result, inputs=inputs)))
    except Exception as e:
        print("RIFF " + json.dumps(dict(error=repr(e))))
