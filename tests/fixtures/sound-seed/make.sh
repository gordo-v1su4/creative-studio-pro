#!/usr/bin/env bash
# Rebuilds the sound-seed fixtures (#137) from ffmpeg's own generators: no outside media, nothing personal.
# Run from the repo root with the pinned ffmpeg: bash tests/fixtures/sound-seed/make.sh
set -euo pipefail
cd "$(dirname "$0")"
F="ffmpeg -hide_banner -loglevel error -y"
V="-c:v libx264 -preset veryslow -crf 36 -pix_fmt yuv420p -r 24"
A="-c:a aac -b:a 48k -ac 1"
# Four 4 s takes. Take 1 and 3 carry sound (a line-like tone, then a hit), 2 and 4 are silent (no audio track).
$F -f lavfi -i "testsrc2=s=320x180:r=24:d=4" -f lavfi -i "aevalsrc='0.4*sin(2*PI*330*t)*(0.6+0.4*sin(2*PI*3*t))':s=44100:d=4" $V $A -shortest take-01.mp4
$F -f lavfi -i "smptebars=s=320x180:r=24:d=4" $V -an take-02.mp4
$F -f lavfi -i "testsrc=s=320x180:r=24:d=4" -f lavfi -i "aevalsrc='0.05*sin(2*PI*110*t)+0.9*sin(2*PI*70*t)*exp(-9*abs(t-2))*gte(t,2)':s=44100:d=4" $V $A -shortest take-03.mp4
$F -f lavfi -i "rgbtestsrc=s=320x180:r=24:d=4" $V -an take-04.mp4
# A 16 s song at 120 bpm: a kick on every beat and a pad that gets louder through intro, verse, chorus, then drops for the outro.
$F -f lavfi -i "aevalsrc='0.8*sin(2*PI*55*t)*exp(-14*mod(t,0.5))+(0.06+0.06*gte(t,4)+0.1*gte(t,8)-0.16*gte(t,12))*sin(2*PI*220*t)*sin(2*PI*0.25*t+1)':s=44100:d=16" -c:a libmp3lame -b:a 64k -ac 1 song.mp3
# A 4 s ambience bed (soft brown noise), looped under the cut.
$F -f lavfi -i "anoisesrc=color=brown:amplitude=0.25:d=4:r=44100" -af "afade=t=in:d=0.2,afade=t=out:st=3.8:d=0.2" -c:a libmp3lame -b:a 48k -ac 1 ambience.mp3
# Three effects: a whoosh, a hit and a riser.
$F -f lavfi -i "anoisesrc=color=pink:amplitude=0.8:d=1:r=44100" -af "highpass=f=600,afade=t=in:d=0.5,afade=t=out:st=0.5:d=0.5" -c:a libmp3lame -b:a 48k -ac 1 fx-whoosh.mp3
$F -f lavfi -i "aevalsrc='0.95*sin(2*PI*50*t)*exp(-7*t)':s=44100:d=0.8" -c:a libmp3lame -b:a 48k -ac 1 fx-hit.mp3
$F -f lavfi -i "aevalsrc='0.5*sin(2*PI*(200*t+300*t*t))*t/2':s=44100:d=2" -c:a libmp3lame -b:a 48k -ac 1 fx-riser.mp3
