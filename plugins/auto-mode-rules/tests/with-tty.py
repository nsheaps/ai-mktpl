"""Test helper: run a command with a new pseudo-terminal as its controlling terminal.

Usage: python3 -I with-tty.py <answer> <command> [args...]
Types <answer> and Enter once the command asks "Type yes", prints everything the
command wrote to the terminal, and exits with the command's exit status.
If WITH_TTY_BEFORE_ANSWER is set, that shell command runs just before the answer is typed.
"""
import os
import pty
import subprocess
import sys

answer, argv = sys.argv[1], sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
out, sent = b"", False
while True:
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    out += chunk
    if not sent and b"Type yes" in out:
        if os.environ.get("WITH_TTY_BEFORE_ANSWER"):
            subprocess.run(["/bin/sh", "-c", os.environ["WITH_TTY_BEFORE_ANSWER"]], check=True)
        os.write(fd, answer.encode() + b"\n")
        sent = True
sys.stdout.write(out.decode(errors="replace"))
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
