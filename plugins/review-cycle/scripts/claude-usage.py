"""Read local Claude dialogs through a private terminal. Never send a model prompt."""

import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time


def read_until(marker):
    data = b""
    while len(data) < 512_000:
        wait = deadline - time.monotonic()
        if wait <= 0 or not select.select([terminal], [], [], wait)[0]:
            break
        chunk = os.read(terminal, 65536)
        if not chunk:
            break
        data += chunk
        screen = re.sub(rb"\x1b\[[0-9;?>]*[A-Za-z]", b" ", data).decode(errors="replace")
        screen = re.sub(r"[^\S\n]+", " ", screen)
        if marker in screen:
            return screen
    raise SystemExit(1)


mode, binary, *args = sys.argv[1:]
deadline = time.monotonic() + 15
pid, terminal = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 90, 160, 0, 0))
    os.execv(binary, [binary, *args, "--tools", ""])

try:
    start = read_until("❯")
    if "Safe mode:" not in start or "Claude Code v2.1.353" not in start:
        raise SystemExit(1)
    os.write(terminal, b"/status\r")
    status = read_until("esc to close")
    if "Setting sources: Command line arguments" not in status:
        raise SystemExit(1)
    print(status)
    if mode == "usage":
        os.write(terminal, b"\x1b")
        read_until("Settings dialog dismissed")
        os.write(terminal, b"/usage\r")
        usage = read_until("esc to close")
        if "Refreshing usage" not in usage:
            raise SystemExit(1)
        if usage.count("esc to close") == 1:
            usage += read_until("esc to close")
        if re.search(r"failed|unavailable|could not|error|usage credits are on", usage, re.I):
            raise SystemExit(1)
        # The first frame can show cached credits while the refresh is pending.
        fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", 100, 180, 0, 0))
        screen = read_until("esc to close")
        if "Current week (all models)" not in screen or "Refreshing usage" in screen:
            raise SystemExit(1)
        print(screen)
finally:
    try:
        os.killpg(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    os.close(terminal)
    os.waitpid(pid, 0)
