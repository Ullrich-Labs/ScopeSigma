"""Exercise the real helper's TTY path with disposable material; emit no secrets."""
import json, os, pty, re, select, secrets, subprocess, sys, termios, time

primary = "Synthetic-" + secrets.token_urlsafe(24)
secondary = primary if len(sys.argv) < 2 else primary + "-different"
master, slave = pty.openpty()
process = subprocess.Popen(["node", "node_modules/tsx/dist/cli.mjs", "scripts/ops/admin-password.ts", "hash"], stdin=slave, stderr=slave, stdout=subprocess.PIPE)
transcript = b""
try:
    for prompt, password in [(b"Admin password: ", primary), (b"Repeat password: ", secondary)]:
        deadline = time.monotonic() + 10
        while prompt not in transcript:
            assert time.monotonic() < deadline, "TTY prompt timed out"
            ready, _, _ = select.select([master], [], [], 0.1)
            if ready:
                transcript += os.read(master, 4096)
        while termios.tcgetattr(slave)[3] & termios.ECHO:
            assert time.monotonic() < deadline, "TTY echo remained enabled"
            time.sleep(0.01)
        os.write(master, password.encode() + b"\r")
    output = process.communicate(timeout=15)[0]
    while select.select([master], [], [], 0)[0]:
        transcript += os.read(master, 4096)
    assert primary.encode() not in output + transcript and secondary.encode() not in output + transcript
    mismatch = primary != secondary
    assert process.returncode == (1 if mismatch else 0)
    assert output == b"" if mismatch else re.fullmatch(rb"SCOPESIGMA_ADMIN_PASSWORD_HASH=scrypt-v1:17:8:1:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}\n", output)
    print(json.dumps({"passed": True, "echoDisabled": True, "mismatch": mismatch}))
finally:
    if process.poll() is None:
        process.kill()
        process.wait()
    os.close(master)
    os.close(slave)
