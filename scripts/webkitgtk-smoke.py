#!/usr/bin/env python3
"""Optional real-WebKit smoke check via WebKitGTK WebDriver (not Playwright).

Complements the Playwright WebKit audit with a second, system WebKit engine
(WebKitGTK 2.54 here) driven through W3C WebDriver actions.

Usage:
    python3 scripts/webkitgtk-smoke.py [--url http://127.0.0.1:5176]
    npm run test:webkitgtk

Default mode starts a private Xvfb display + WebKitWebDriver, opens the app at
a phone viewport (390x844 by default), and verifies:
  * mobile bottom nav is present and there is no horizontal overflow
  * W3C wheel actions really scroll the document (trusted input path)
  * a trusted pointer tap switches the bottom nav to Memorize
  * /games/ loads and wheel-scrolls too

Real-touch mode (`--real-touch`) uses an isolated Xorg server with the dummy
video driver + the `inputtest` touch driver, then injects real XInput2
touchscreen events (one-finger swipe + two-finger pinch) while driving the
browser through WebKitWebDriver. It verifies:
  * a real one-finger touch swipe scrolls `/` and `/games/`
  * a real two-finger pinch does NOT zoom the app (reader and games)
  * the same pinch DOES zoom a control page without the zoom lock, proving the
    injection path works
It needs `Xorg`, `inputtest_drv.so` (from xorg-server) and `dummy_drv.so`
(xf86-video-dummy). On Arch-like x86_64 hosts pass `--download-dummy` once to
cache an ABI-compatible package under ~/.cache/scriptureengine/xorg-dummy;
otherwise install xf86-video-dummy or pass `--dummy-driver PATH`.

Skips (exit 0) when required tools are not installed.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_URL = "http://127.0.0.1:5176"
VIEWPORT = (390, 844)


class WDError(RuntimeError):
    pass


class Driver:
    def __init__(self, base: str, session_id: str | None = None):
        self.base = base.rstrip("/")
        self.session_id = session_id

    def request(self, method: str, path: str, body=None, timeout: float = 30.0):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode() or "{}"
                return json.loads(raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode()
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                payload = {"value": {"error": "http_error", "message": raw[:400]}}
            value = payload.get("value", {})
            if isinstance(value, dict):
                raise WDError(f"{value.get('error', 'error')}: {value.get('message', raw[:400])}")
            raise WDError(raw[:400])
        except urllib.error.URLError as exc:
            raise WDError(f"cannot reach WebDriver at {self.base}: {exc}") from exc

    def status(self):
        return self.request("GET", "/status")

    def new_session(self):
        result = self.request("POST", "/session", {"capabilities": {"alwaysMatch": {}}})
        self.session_id = result["value"]["sessionId"]
        return result["value"].get("capabilities", {})

    def delete_session(self):
        if not self.session_id:
            return
        try:
            self.request("DELETE", f"/session/{self.session_id}", timeout=10)
        except Exception:
            pass
        self.session_id = None

    def _session_path(self, suffix: str) -> str:
        if not self.session_id:
            raise WDError("no active session")
        return f"/session/{self.session_id}{suffix}"

    def set_rect(self, width: int, height: int):
        self.request("POST", self._session_path("/window/rect"), {"x": 0, "y": 0, "width": width, "height": height})

    def navigate(self, url: str):
        self.request("POST", self._session_path("/url"), {"url": url}, timeout=60)

    def execute(self, script: str, args=()):
        result = self.request(
            "POST",
            self._session_path("/execute/sync"),
            {"script": script, "args": list(args)},
        )
        return result.get("value")

    def perform_actions(self, actions):
        self.request("POST", self._session_path("/actions"), {"actions": actions})

    def wheel(self, x: int, y: int, delta_y: int, delta_x: int = 0):
        self.perform_actions([
            {
                "type": "wheel",
                "id": "wheel",
                "actions": [{
                    "type": "scroll",
                    "x": x,
                    "y": y,
                    "deltaX": delta_x,
                    "deltaY": delta_y,
                    "duration": 100,
                }],
            }
        ])

    def mouse_click(self, x: int, y: int):
        self.perform_actions([
            {
                "type": "pointer",
                "id": "mouse",
                "parameters": {"pointerType": "mouse"},
                "actions": [
                    {"type": "pointerMove", "duration": 0, "x": x, "y": y, "origin": "viewport"},
                    {"type": "pointerDown", "button": 0},
                    {"type": "pause", "duration": 40},
                    {"type": "pointerUp", "button": 0},
                ],
            }
        ])


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def start_xvfb() -> tuple[subprocess.Popen, str]:
    for number in range(90, 140):
        lock = f"/tmp/.X{number}-lock"
        sock = f"/tmp/.X11-unix/X{number}"
        if os.path.exists(lock) or os.path.exists(sock):
            continue
        proc = subprocess.Popen(
            ["Xvfb", f":{number}", "-screen", "0", "1024x1024x24", "-nolisten", "tcp"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        for _ in range(50):
            if sock and os.path.exists(sock):
                return proc, f":{number}"
            if proc.poll() is not None:
                break
            time.sleep(0.1)
        if proc.poll() is None:
            stop_process_group(proc)
    raise RuntimeError("could not start Xvfb")


def stop_process_group(proc: subprocess.Popen | None):
    if not proc or proc.poll() is not None:
        return
    try:
        pgid = os.getpgid(proc.pid)
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        proc.wait(timeout=3)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except ProcessLookupError:
            pass


def start_driver(display: str) -> tuple[subprocess.Popen, Driver]:
    port = free_port()
    env = os.environ.copy()
    env["DISPLAY"] = display
    env.pop("WAYLAND_DISPLAY", None)
    env["GDK_BACKEND"] = "x11"
    proc = subprocess.Popen(
        ["WebKitWebDriver", f"--port={port}"],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    driver = Driver(f"http://127.0.0.1:{port}")
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError("WebKitWebDriver exited early")
        try:
            status = driver.status()
            if status.get("value", {}).get("ready"):
                return proc, driver
        except WDError:
            time.sleep(0.1)
    stop_process_group(proc)
    raise RuntimeError("WebKitWebDriver did not become ready")


def wait_for(driver: Driver, script: str, predicate, timeout: float = 10.0, label: str = "condition", interval: float = 0.15):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = driver.execute(script)
        if predicate(last):
            return last
        time.sleep(interval)
    raise AssertionError(f"timed out waiting for {label}; last value: {last!r}")


def require(condition: bool, message: str):
    if not condition:
        raise AssertionError(message)
    print(f"  ok: {message}")


def open_page(driver: Driver, url: str, ready_script: str, label: str):
    driver.navigate(url)
    wait_for(driver, ready_script, lambda v: bool(v), timeout=20, label=label)


def check_reader(driver: Driver, base_url: str):
    print("main app at phone viewport:")
    open_page(
        driver,
        base_url.rstrip("/") + "/",
        """
        const main = document.querySelector('#main-content');
        const nav = document.querySelector('nav[aria-label="Quick navigation"]');
        return Boolean(main && nav && main.innerText.trim().length > 20);
        """,
        "reader shell",
    )
    info = driver.execute(
        """
        return {
          innerWidth, innerHeight,
          overflow: document.documentElement.scrollWidth - innerWidth,
          docHeight: document.documentElement.scrollHeight,
          navCount: document.querySelectorAll('nav[aria-label="Quick navigation"] button').length,
          title: document.title,
        };
        """
    )
    print(f"    viewport {info['innerWidth']}x{info['innerHeight']} (doc height {info['docHeight']})")
    require(info["innerWidth"] >= 300, "phone-width viewport is active")
    require(info["navCount"] == 6, "bottom nav renders six controls")
    require(info["overflow"] <= 0, "no horizontal overflow on the reader")
    require(info["docHeight"] > info["innerHeight"] + 100, "reader document is scrollable")

    driver.execute("window.scrollTo(0, 0); return window.scrollY;")
    driver.wheel(info["innerWidth"] // 2, info["innerHeight"] // 2, 400)
    scrolled = wait_for(
        driver,
        "return window.scrollY;",
        lambda y: isinstance(y, (int, float)) and y > 50,
        timeout=5,
        label="trusted wheel scroll",
    )
    require(scrolled > 50, f"trusted wheel action scrolled the reader (scrollY={scrolled})")

    target = driver.execute(
        """
        const button = [...document.querySelectorAll('nav[aria-label="Quick navigation"] button')]
          .find((b) => b.textContent.includes('Memorize'));
        if (!button) return null;
        const rect = button.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        """
    )
    require(bool(target), "Memorize bottom-nav button is present")
    driver.mouse_click(round(target["x"]), round(target["y"]))
    wait_for(
        driver,
        """
        const current = document.querySelector('nav[aria-label="Quick navigation"] button[aria-current="page"]');
        const main = document.querySelector('#main-content');
        return {
          current: current ? current.textContent.trim() : '',
          memorized: Boolean(main && main.innerText.includes('Memorize')),
        };
        """,
        lambda v: "Memorize" in v.get("current", "") or v.get("memorized"),
        timeout=10,
        label="Memorize tap",
    )
    print("  ok: trusted pointer tap switched to Memorize")


def check_games(driver: Driver, base_url: str):
    print("games page at phone viewport:")
    open_page(
        driver,
        base_url.rstrip("/") + "/games/",
        "return document.body.innerText.includes('Orbital Junkyard');",
        "games shell",
    )
    geom = driver.execute("return { innerWidth, innerHeight };")
    info = driver.execute(
        """
        return {
          innerWidth, innerHeight,
          overflow: document.documentElement.scrollWidth - innerWidth,
          docHeight: document.documentElement.scrollHeight,
        };
        """
    )
    require(info["overflow"] <= 0, "no horizontal overflow on /games/")
    require(info["docHeight"] > info["innerHeight"] + 50, "games document is scrollable")
    driver.execute("window.scrollTo(0, 0); return window.scrollY;")
    driver.wheel(info["innerWidth"] // 2, info["innerHeight"] // 2, 500)
    scrolled = wait_for(
        driver,
        "return window.scrollY;",
        lambda y: isinstance(y, (int, float)) and y > 50,
        timeout=5,
        label="games wheel scroll",
    )
    require(scrolled > 50, f"trusted wheel action scrolled /games/ (scrollY={scrolled})")


class RealTouchError(RuntimeError):
    pass


def find_inputtest_driver() -> str | None:
    candidates = [
        "/usr/lib/xorg/modules/input/inputtest_drv.so",
        "/usr/lib64/xorg/modules/input/inputtest_drv.so",
        "/usr/lib/x86_64-linux-gnu/xorg/modules/input/inputtest_drv.so",
    ]
    for path in candidates:
        if os.path.exists(path):
            return path
    return None


def arch_dummy_cache_path() -> str:
    return os.path.join(os.path.expanduser("~"), ".cache", "scriptureengine", "xorg-dummy", "dummy_drv.so")


def download_arch_dummy_driver() -> str:
    """Fetch an xf86-video-dummy built for Xorg ABI 25 (xorg-server 21.1)."""
    cache = arch_dummy_cache_path()
    if os.path.exists(cache):
        return cache
    os_release = ""
    try:
        with open("/etc/os-release", encoding="utf-8") as fh:
            os_release = fh.read().lower()
    except OSError:
        pass
    if "arch" not in os_release and "cachyos" not in os_release:
        raise RealTouchError("automatic dummy driver download is only implemented for Arch-like hosts; install xf86-video-dummy or pass --dummy-driver PATH")
    if os.uname().machine != "x86_64":
        raise RealTouchError("automatic dummy driver download requires x86_64")
    if not shutil.which("tar") or not (shutil.which("zstd") or shutil.which("unzstd")):
        raise RealTouchError("need tar + zstd to extract the Arch dummy driver package")
    url = "https://archive.archlinux.org/packages/x/xf86-video-dummy/xf86-video-dummy-0.4.1-3-x86_64.pkg.tar.zst"
    print(f"  fetching xf86-video-dummy (Xorg ABI 25) from {url}")
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="xorg-dummy-") as tmp:
        pkg = os.path.join(tmp, "dummy.pkg.tar.zst")
        try:
            with urllib.request.urlopen(url, timeout=60) as resp, open(pkg, "wb") as out:
                shutil.copyfileobj(resp, out)
        except Exception as exc:
            raise RealTouchError(f"could not download xf86-video-dummy: {exc}") from exc
        result = subprocess.run(["tar", "--zstd", "-xf", pkg, "-C", tmp], capture_output=True, text=True)
        if result.returncode != 0:
            raise RealTouchError(f"could not extract xf86-video-dummy: {result.stderr.strip()}")
        extracted = os.path.join(tmp, "usr", "lib", "xorg", "modules", "drivers", "dummy_drv.so")
        if not os.path.exists(extracted):
            raise RealTouchError("dummy_drv.so missing from downloaded package")
        shutil.copy2(extracted, cache)
    os.chmod(cache, 0o755)
    return cache


def find_dummy_driver(arg_path: str | None, download: bool) -> str | None:
    if arg_path:
        if not os.path.exists(arg_path):
            raise RealTouchError(f"--dummy-driver not found: {arg_path}")
        return arg_path
    env_path = os.environ.get("XORG_DUMMY_DRIVER")
    if env_path and os.path.exists(env_path):
        return env_path
    candidates = [
        arch_dummy_cache_path(),
        "/usr/lib/xorg/modules/drivers/dummy_drv.so",
        "/usr/lib64/xorg/modules/drivers/dummy_drv.so",
        "/usr/lib/x86_64-linux-gnu/xorg/modules/drivers/dummy_drv.so",
    ]
    for path in candidates:
        if os.path.exists(path):
            return path
    if download:
        return download_arch_dummy_driver()
    return None


def pick_free_display() -> int:
    for number in range(90, 140):
        if not os.path.exists(f"/tmp/.X{number}-lock") and not os.path.exists(f"/tmp/.X11-unix/X{number}"):
            return number
    raise RealTouchError("no free X display number in :90-:139")


def start_xorg(dummy_driver: str, inputtest_driver: str, workdir: str) -> tuple[subprocess.Popen, str, str]:
    display_number = pick_free_display()
    display = f":{display_number}"
    touch_socket = os.path.join(workdir, "inputtest.sock")
    module_roots = []
    # Xorg expects ModulePath entries to be the modules directory, then appends
    # /drivers or /input; add the roots of the supplied modules when non-system.
    for module in (dummy_driver, inputtest_driver):
        modules_dir = os.path.dirname(os.path.dirname(os.path.realpath(module)))
        if modules_dir not in module_roots and modules_dir != "/usr/lib/xorg/modules":
            module_roots.append(modules_dir)
    module_path = ",".join(["/usr/lib/xorg/modules", *module_roots])
    config_path = os.path.join(workdir, "xorg.conf")
    log_path = os.path.join(workdir, "xorg.log")
    config = f"""Section "Files"
    ModulePath "{module_path}"
EndSection

Section "ServerFlags"
    Option "AutoAddDevices" "false"
    Option "AutoEnableDevices" "false"
EndSection

Section "ServerLayout"
    Identifier "layout"
    Screen 0 "screen" 0 0
    InputDevice "touchtester" "CorePointer"
EndSection

Section "Device"
    Identifier "dummyvideo"
    Driver "dummy"
    VideoRam 256000
EndSection

Section "Monitor"
    Identifier "monitor"
    HorizSync 10-200
    VertRefresh 10-200
EndSection

Section "Screen"
    Identifier "screen"
    Device "dummyvideo"
    Monitor "monitor"
    DefaultDepth 24
    SubSection "Display"
        Depth 24
    EndSubSection
EndSection

Section "InputDevice"
    Identifier "touchtester"
    Driver "inputtest"
    Option "SocketPath" "{touch_socket}"
    Option "DeviceType" "Touch"
    Option "TouchCount" "5"
EndSection
"""
    with open(config_path, "w", encoding="utf-8") as fh:
        fh.write(config)
    xorg_bin = "/usr/lib/Xorg" if os.path.exists("/usr/lib/Xorg") else (shutil.which("Xorg") or "Xorg")
    proc = subprocess.Popen(
        [xorg_bin, display, "-config", config_path, "-logfile", log_path, "-noreset", "-ac", "-nolisten", "tcp"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    for _ in range(80):
        if proc.poll() is not None:
            tail = ""
            try:
                with open(log_path, encoding="utf-8", errors="replace") as fh:
                    tail = "".join(fh.readlines()[-12:])
            except OSError:
                pass
            raise RealTouchError(f"Xorg exited early on {display}: {tail.strip()}")
        if os.path.exists(touch_socket):
            return proc, display, touch_socket
        time.sleep(0.1)
    stop_process_group(proc)
    raise RealTouchError("Xorg did not create the inputtest socket")


class InputTestClient:
    """Client for xorg-server inputtest touch protocol (XInput2 injection)."""

    EV_CLIENT_VERSION = 0
    EV_WAIT_FOR_SYNC = 1
    EV_TOUCH = 6
    XI_TOUCH_BEGIN = 18
    XI_TOUCH_UPDATE = 19
    XI_TOUCH_END = 20

    def __init__(self, path: str, width: int, height: int, offset_x: int, offset_y: int):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(path)
        self.sock.settimeout(4)
        self.width = width
        self.height = height
        self.offset_x = offset_x
        self.offset_y = offset_y
        self.sock.sendall(struct.pack("<IIHH", 12, self.EV_CLIENT_VERSION, 1, 1))
        response = self.sock.recv(64)
        if len(response) < 12:
            raise RealTouchError("inputtest handshake failed")

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass

    def _touch(self, touch_id: int, touch_type: int, x: float, y: float):
        # inputtest expects absolute touch coordinates normalised to 0..0xffff.
        valuators = [0.0] * 64
        valuators[0] = (x + self.offset_x) / self.width * 65535.0
        valuators[1] = (y + self.offset_y) / self.height * 65535.0
        valuators[4] = 2047.0  # pressure
        mask = ((1 << 0) | (1 << 1) | (1 << 4)).to_bytes(8, "little")
        payload = (
            struct.pack("<II", touch_id, touch_type)
            + struct.pack("<I", 0)
            + mask
            + b"\0" * 4
            + struct.pack("<64d", *valuators)
            + b"\0" * 512
        )
        self.sock.sendall(struct.pack("<II", 8 + len(payload), self.EV_TOUCH) + payload)

    def sync(self):
        self.sock.sendall(struct.pack("<II", 8, self.EV_WAIT_FOR_SYNC))
        data = b""
        while len(data) < 8:
            chunk = self.sock.recv(8 - len(data))
            if not chunk:
                break
            data += chunk
        if len(data) < 8:
            raise RealTouchError("inputtest sync response timed out")

    def swipe_up(self, x: float, start_y: float, end_y: float, steps: int = 22):
        self._touch(0, self.XI_TOUCH_BEGIN, x, start_y)
        time.sleep(0.03)
        for i in range(1, steps + 1):
            y = start_y + (end_y - start_y) * i / steps
            self._touch(0, self.XI_TOUCH_UPDATE, x, y)
            time.sleep(0.016)
        self._touch(0, self.XI_TOUCH_END, x, end_y)
        self.sync()

    def tap(self, x: float, y: float):
        self._touch(0, self.XI_TOUCH_BEGIN, x, y)
        time.sleep(0.04)
        self._touch(0, self.XI_TOUCH_END, x, y)
        self.sync()

    def pinch_out(self, cx: float, cy: float, start_gap: int = 45, end_gap: int = 115, steps: int = 7):
        self._touch(0, self.XI_TOUCH_BEGIN, cx - start_gap, cy)
        time.sleep(0.02)
        self._touch(1, self.XI_TOUCH_BEGIN, cx + start_gap, cy)
        time.sleep(0.02)
        for i in range(1, steps + 1):
            gap = start_gap + (end_gap - start_gap) * i / steps
            self._touch(0, self.XI_TOUCH_UPDATE, cx - gap, cy)
            self._touch(1, self.XI_TOUCH_UPDATE, cx + gap, cy)
            time.sleep(0.02)
        self._touch(0, self.XI_TOUCH_END, cx - end_gap, cy)
        self._touch(1, self.XI_TOUCH_END, cx + end_gap, cy)
        self.sync()


def open_real_touch_client(driver: Driver, socket_path: str) -> tuple[dict, InputTestClient]:
    geom = driver.execute(
        """
        return {
          innerWidth, innerHeight, outerWidth, outerHeight,
          screenX, screenY, screenWidth: screen.width, screenHeight: screen.height,
        };
        """
    )
    offset_x = round(geom["screenX"] + (geom["outerWidth"] - geom["innerWidth"]) / 2)
    offset_y = round(geom["screenY"] + (geom["outerHeight"] - geom["innerHeight"]))
    client = InputTestClient(
        socket_path,
        geom["screenWidth"],
        geom["screenHeight"],
        offset_x,
        offset_y,
    )
    return geom, client


def check_real_touch_reader(driver: Driver, base_url: str, touch: InputTestClient, screen: dict):
    print("real touch: reader:")
    open_page(
        driver,
        base_url.rstrip("/") + "/",
        """
        const main = document.querySelector('#main-content');
        const nav = document.querySelector('nav[aria-label="Quick navigation"]');
        return Boolean(main && nav && main.innerText.trim().length > 20);
        """,
        "reader shell",
    )
    info = driver.execute(
        """
        return {
          innerWidth, innerHeight,
          overflow: document.documentElement.scrollWidth - innerWidth,
          docHeight: document.documentElement.scrollHeight,
          navCount: document.querySelectorAll('nav[aria-label="Quick navigation"] button').length,
        };
        """
    )
    print(f"    viewport {info['innerWidth']}x{info['innerHeight']} (screen {screen['screenWidth']}x{screen['screenHeight']})")
    require(info["innerWidth"] >= 300, "phone-width viewport is active")
    require(info["navCount"] == 6, "bottom nav renders six controls")
    require(info["overflow"] <= 0, "no horizontal overflow on the reader")

    driver.execute("window.scrollTo(0, 0); return window.scrollY;")
    touch.swipe_up(info["innerWidth"] / 2, info["innerHeight"] * 0.78, info["innerHeight"] * 0.22)
    scrolled = wait_for(
        driver,
        "return window.scrollY;",
        lambda y: isinstance(y, (int, float)) and y > 50,
        timeout=5,
        label="real touch swipe scroll",
    )
    require(scrolled > 50, f"one-finger touch swipe scrolled the reader (scrollY={scrolled})")

    target = driver.execute(
        """
        const button = [...document.querySelectorAll('nav[aria-label="Quick navigation"] button')]
          .find((b) => b.textContent.includes('Memorize'));
        if (!button) return null;
        const rect = button.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        """
    )
    require(bool(target), "Memorize bottom-nav button is present")
    touch.tap(round(target["x"]), round(target["y"]))
    wait_for(
        driver,
        """
        const current = document.querySelector('nav[aria-label="Quick navigation"] button[aria-current="page"]');
        const main = document.querySelector('#main-content');
        return {
          current: current ? current.textContent.trim() : '',
          memorized: Boolean(main && main.innerText.includes('Memorize')),
        };
        """,
        lambda v: "Memorize" in v.get("current", "") or v.get("memorized"),
        timeout=10,
        label="real touch tap",
    )
    print("  ok: real touch tap switched to Memorize")

    # Back to the reader for the zoom-lock pinch check.
    open_page(
        driver,
        base_url.rstrip("/") + "/",
        """
        const main = document.querySelector('#main-content');
        return Boolean(main && main.innerText.trim().length > 20);
        """,
        "reader shell 2",
    )
    info = driver.execute("return { innerWidth, innerHeight };")
    driver.execute("window.scrollTo(0, 0); return window.scrollY;")
    touch.pinch_out(info["innerWidth"] / 2, info["innerHeight"] / 2)
    zoom = driver.execute("return { scale: visualViewport.scale, iw: innerWidth };")
    require(abs(zoom["scale"] - 1) < 0.05 and zoom["iw"] == info["innerWidth"],
            f"two-finger pinch does not zoom the reader (scale={zoom['scale']:.3f})")


def check_real_touch_games(driver: Driver, base_url: str, touch: InputTestClient, screen: dict):
    print("real touch: games:")
    open_page(
        driver,
        base_url.rstrip("/") + "/games/",
        "return document.body.innerText.includes('Orbital Junkyard');",
        "games shell",
    )
    geom = driver.execute("return { innerWidth, innerHeight };")
    info = driver.execute(
        "return { innerWidth, innerHeight, overflow: document.documentElement.scrollWidth - innerWidth, docHeight: document.documentElement.scrollHeight };"
    )
    require(info["overflow"] <= 0, "no horizontal overflow on /games/")
    driver.execute("window.scrollTo(0, 0); return window.scrollY;")
    touch.swipe_up(info["innerWidth"] / 2, info["innerHeight"] * 0.78, info["innerHeight"] * 0.22)
    scrolled = wait_for(
        driver,
        "return window.scrollY;",
        lambda y: isinstance(y, (int, float)) and y > 50,
        timeout=5,
        label="games real touch scroll",
    )
    require(scrolled > 50, f"one-finger touch swipe scrolled /games/ (scrollY={scrolled})")
    driver.execute("window.scrollTo(0, 0); return window.scrollY;")
    touch.pinch_out(geom["innerWidth"] / 2, geom["innerHeight"] / 2)
    zoom = driver.execute("return { scale: visualViewport.scale, iw: innerWidth };")
    require(abs(zoom["scale"] - 1) < 0.05 and zoom["iw"] == geom["innerWidth"],
            f"two-finger pinch does not zoom /games/ (scale={zoom['scale']:.3f})")


def check_real_touch_control(driver: Driver, touch: InputTestClient):
    print("real touch: control page (unlocked):")
    html = (
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'
        "<style>body{margin:0}div{height:3000px;background:linear-gradient(red,blue)}</style><div>control</div>"
    )
    driver.navigate("data:text/html," + urllib.parse.quote(html))
    time.sleep(0.4)
    info = driver.execute("return { innerWidth, innerHeight };")
    touch.pinch_out(info["innerWidth"] / 2, info["innerHeight"] / 2)
    zoom = driver.execute("return { scale: visualViewport.scale };")
    require(zoom["scale"] > 1.3, f"same pinch zooms an unlocked control page (scale={zoom['scale']:.3f})")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default=os.environ.get("BASE_URL", DEFAULT_URL), help=f"app base URL (default {DEFAULT_URL})")
    parser.add_argument("--width", type=int, default=VIEWPORT[0])
    parser.add_argument("--height", type=int, default=VIEWPORT[1])
    parser.add_argument("--real-touch", action="store_true", help="inject real XInput2 touchscreen events via isolated Xorg + inputtest driver")
    parser.add_argument("--dummy-driver", default=None, help="path to dummy_drv.so for --real-touch")
    parser.add_argument("--download-dummy", action="store_true", help="cache the Arch ABI-25 xf86-video-dummy if no dummy driver is found")
    args = parser.parse_args()

    if args.real_touch:
        missing = [tool for tool in ("WebKitWebDriver",) if not shutil.which(tool)]
        if not os.path.exists("/usr/lib/Xorg") and not shutil.which("Xorg"):
            missing.append("Xorg")
        inputtest = find_inputtest_driver()
        if not inputtest:
            missing.append("inputtest_drv.so")
        if missing:
            print(f"SKIP: missing {', '.join(missing)} (optional WebKitGTK real-touch smoke)")
            return 0
        try:
            dummy = find_dummy_driver(args.dummy_driver, args.download_dummy)
        except RealTouchError as exc:
            print(f"SKIP: {exc}")
            return 0
        if not dummy:
            print("SKIP: no dummy_drv.so found (install xf86-video-dummy, pass --dummy-driver PATH, or --download-dummy on Arch)")
            return 0
    else:
        missing = [tool for tool in ("WebKitWebDriver", "Xvfb") if not shutil.which(tool)]
        if missing:
            print(f"SKIP: missing {', '.join(missing)} (optional WebKitGTK WebDriver smoke)")
            return 0

    xvfb = driver_proc = xorg = None
    driver = None
    workdir = None
    try:
        if args.real_touch:
            workdir = tempfile.mkdtemp(prefix="wk-real-touch-")
            xorg, display, touch_socket = start_xorg(dummy, inputtest, workdir)
        else:
            xvfb, display = start_xvfb()
        driver_proc, driver = start_driver(display)
        caps = driver.new_session()
        label = "real-touch " if args.real_touch else ""
        print(f"WebKitGTK {caps.get('browserVersion', '?')} via WebKitWebDriver ({label}mode) at {args.url}")
        driver.set_rect(args.width, args.height)
        if args.real_touch:
            # inputtest accepts exactly one client connection per Xorg start.
            driver.navigate(args.url.rstrip("/") + "/")
            wait_for(
                driver,
                "return document.querySelector('#main-content') && document.querySelector('#main-content').innerText.trim().length > 20;",
                lambda v: bool(v),
                timeout=20,
                label="reader shell before touch socket",
            )
            screen, touch = open_real_touch_client(driver, touch_socket)
            try:
                check_real_touch_reader(driver, args.url, touch, screen)
                check_real_touch_games(driver, args.url, touch, screen)
                check_real_touch_control(driver, touch)
            finally:
                touch.close()
            print("PASS: WebKitGTK real-touch smoke")
        else:
            check_reader(driver, args.url)
            check_games(driver, args.url)
            print("PASS: WebKitGTK WebDriver smoke")
        return 0
    except Exception as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        return 1
    finally:
        if driver:
            driver.delete_session()
        stop_process_group(driver_proc)
        stop_process_group(xorg)
        stop_process_group(xvfb)
        if workdir and os.path.isdir(workdir):
            shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
