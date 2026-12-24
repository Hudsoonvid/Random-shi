# mouse-hop

Push your cursor into the side of the screen. Your Logitech mouse switches to the
other computer (Easy-Switch) and the cursor appears at the same height there.

Needs: an Easy-Switch Logitech mouse paired to both computers, both on the same
network. macOS and Windows.

(Logitech's own "Flow" in Logi Options+ does this too, if you'd rather not run a script.)

## Setup (on BOTH computers)

macOS:

```bash
python3 -m venv .venv
```

```bash
.venv/bin/pip install -r requirements.txt
```

```bash
.venv/bin/python mousehop.py probe
```

Windows:

```bash
py -m pip install -r requirements.txt
```

```bash
py mousehop.py probe
```

`probe` prints which channel that computer is on. Switch the mouse to each
computer and write both numbers down.

## Run

Example: MacBook is channel 1 and on the left, other PC is channel 2 and on the right.

MacBook:

```bash
.venv/bin/python mousehop.py run --edge right --peer OTHER_PC_IP --host 2 --key pick-a-password
```

Other PC (Windows):

```bash
py mousehop.py run --edge left --peer MACBOOK_IP --host 1 --key pick-a-password
```

## If it doesn't work

- **macOS says it can't open the device / probe finds nothing:** System Settings,
  Privacy & Security, Input Monitoring, allow your terminal, then reopen it.
- **Windows firewall popup:** allow Python on private networks (UDP port 45654).
- **"did not answer":** wrong IP, different password, or the script isn't running
  over there. The mouse stays put on purpose so it can't get stranded.
- **Test the switch by itself:** `mousehop.py switch 2`. To get back, use the
  button under the mouse.
- The MacBook trackpad hitting the edge also counts while the mouse is connected.
