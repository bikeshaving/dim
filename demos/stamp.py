# Reads what a tmux pane writes and keeps it as an asciinema v2 cast.
import json, os, sys, time
out, cols, rows = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
start = time.time()
with open(out, "w") as cast:
    cast.write(json.dumps({"version": 2, "width": cols, "height": rows}) + "\n")
    while True:
        data = os.read(0, 65536)
        if not data:
            break
        cast.write(json.dumps([round(time.time() - start, 4), "o", data.decode("utf-8", "replace")]) + "\n")
        cast.flush()
