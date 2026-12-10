# Records a demo of Dim as a GIF: python3 demos/record.py demos/hero.json
#
# Dim runs in tmux, which answers what Dim asks of its terminal as a
# terminal does, on a copy of the sample project in a home folder of its
# own, so the tree shows ~/trails. The script's keys are typed at a
# person's pace, what Dim writes is kept with its times, and agg makes the
# GIF from that, next to the script.
import json, os, shutil, subprocess, sys, tempfile, time

here = os.path.dirname(os.path.abspath(__file__))
repo = os.path.dirname(here)
script_path = os.path.abspath(sys.argv[1])
script = json.load(open(script_path))
cols, rows = script["cols"], script["rows"]
out = os.path.splitext(script_path)[0]

# Its real path, so that the home folder Dim is given is the one it finds.
work = os.path.realpath(tempfile.mkdtemp(prefix="dim-demo-"))
home = os.path.join(work, "home")
project = os.path.join(home, "trails")
shutil.copytree(os.path.join(here, "trails"), project)
os.makedirs(os.path.join(project, "node_modules"))
os.symlink(
    os.path.join(repo, "node_modules", "typescript"),
    os.path.join(project, "node_modules", "typescript"),
)
with open(os.path.join(project, ".gitignore"), "w") as ignore:
    ignore.write("node_modules\n")
git = ["git", "-C", project, "-c", "user.name=demo", "-c", "user.email=demo@example.com"]
subprocess.run(["git", "init", "-q", "-b", "main", project], check=True)
subprocess.run([*git, "add", "-A"], check=True)
subprocess.run([*git, "commit", "-q", "-m", "Trails"], check=True)

env = {
    "HOME": home,
    "XDG_CONFIG_HOME": os.path.join(home, ".config"),
    "XDG_STATE_HOME": os.path.join(home, ".local", "state"),
    "COLORTERM": "truecolor",
}
command = ["bun", os.path.join(repo, "src", "main.ts"), *script["files"]]


def tmux(*args):
    subprocess.run(
        ["tmux", "-L", "dimdemo", "-f", "/dev/null", *args],
        check=False, stderr=subprocess.DEVNULL,
    )


def quoted(words):
    return " ".join("'" + word.replace("'", "'\\''") + "'" for word in words)


cast = os.path.join(work, "demo.cast")
tmux("kill-server")
tmux(
    "new-session", "-d", "-s", "demo", "-x", str(cols), "-y", str(rows),
    f"cd {quoted([project])} && sleep 1 && exec env "
    + quoted([f"{k}={v}" for k, v in env.items()]) + " " + quoted(command),
)
# Dim asks its terminal what the background is, and picks its colours by it.
tmux("set-option", "-t", "demo", "window-style", "bg=#1c1f2b,fg=#c0caf5")
tmux(
    "pipe-pane", "-o", "-t", "demo",
    quoted(["python3", "-I", os.path.join(here, "stamp.py"), cast, str(cols), str(rows)]),
)
time.sleep(script.get("startup", 10))
for step in script["steps"]:
    for char in step.get("type", ""):
        tmux("send-keys", "-t", "demo", "-l", char)
        time.sleep(step.get("each", 0.08))
    if "key" in step:
        tmux("send-keys", "-t", "demo", step["key"])
    time.sleep(step.get("wait", 0.8))
tmux("kill-server")

theme = ",".join([
    "1c1f2b", "c0caf5",
    "15161e", "f7768e", "9ece6a", "e0af68", "7aa2f7", "bb9af7", "7dcfff", "a9b1d6",
    "414868", "f7768e", "9ece6a", "e0af68", "7aa2f7", "bb9af7", "7dcfff", "c0caf5",
])
subprocess.run(
    ["agg", "--idle-time-limit", "1.5", "--last-frame-duration", "3",
     "--font-size", "16", "--theme", theme, cast, out + ".gif"],
    check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
)
# DEMO_CAST=path keeps the recording, to play or look at a moment of it.
if os.environ.get("DEMO_CAST"):
    shutil.copy(cast, os.environ["DEMO_CAST"])
shutil.rmtree(work)
print(out + ".gif")
