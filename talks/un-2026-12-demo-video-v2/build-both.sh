#!/bin/bash
# Builds both cuts: with the EqualTiles intro (timeline.json) and without (timeline-nointro.json)
set -e; cd "$(dirname "$0")"; export NODE_PATH=$(npm root -g)
V=/mnt/project-files/un-talk/video/v2
node overlays.cjs && python3 compose.py out/intro.mp4 && cp out/intro.mp4 $V/the-earth-is-round-demo-v2-equaltiles-intro.mp4
cp timeline.json /tmp/tl.json; cp timeline-nointro.json timeline.json
node overlays.cjs && python3 compose.py out/nointro.mp4 && cp out/nointro.mp4 $V/the-earth-is-round-demo-v2.mp4
cp /tmp/tl.json timeline.json; echo BOTH-DONE
