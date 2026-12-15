# Credits and third-party work

The code in `brain/`, `skill/` and `hardening/` was written for this project. It depends on, adapts and learned from the work below. When something new draws on someone else's work, add it here.

Last checked against the code and the robot: 2026-12-15.

## Included in this repository

| What | Where | Whose | License |
|---|---|---|---|
| `ws` 8.23.2, whole package | `brain/vendor/ws-8.23.2.tgz` | Copyright (c) 2011 Einar Otto Stangvik; (c) 2013 Arnout Kazemier and contributors; (c) 2016 Luigi Pinca and contributors. https://github.com/websockets/ws | MIT; the license text is inside the package |

## Adapted in our code

| Our file | What came from elsewhere | Source | License |
|---|---|---|---|
| `brain/hub.js` | Message names, fields and order of Jibo's listening connection, and the form of the token reply | OpenJibo, in [JiboExperiments](https://github.com/Jibo-Revival-Group/JiboExperiments) | MIT (A) |
| `brain/esml.js` | Most of the list of allowed speech tags, and the approach to cleaning text before speech | [Jibo-llm](https://github.com/Jibo-Revival-Group/Jibo-llm) | MIT, stated in its README (B) |
| `brain/persona.md` | The idea of opening most replies with one gesture | Jibo-llm | MIT, stated in its README (B) |
| `skill/jibo-agent/jibo-agent.js` | The order of robot calls for face enrollment, and one-line camera and attention calls | Jibo's stock skills, read in [JiboOs](https://github.com/Jibo-Revival-Group/JiboOs) | Jibo, Inc.; JiboOs states no license |
| `brain/expressions.js` | Names of animations, categories and sounds. The animations and sounds are not in this repository | Jibo's own animation database | Jibo, Inc. |
| `wiki/` | Setup commands, command sequences and settings quoted as instructions | [Jibo DFU Mod Toolkit](https://github.com/Jibo-Revival-Group/Jibo-DFU-Mod-Toolkit), [JiboDocs](https://github.com/Jibo-Revival-Group/JiboDocs), [Re-Commander](https://github.com/Jibo-Revival-Group/Re-Commander) | GPL-3.0; none stated; BSD-3-Clause |

`hardening/test.sh` copies stock config files from downloaded community repos while it runs. They are not stored here.

## On the robot, not in this repository

| What | Whose | License |
|---|---|---|
| Wi-Fi and address display on the boot screen (six files), and the start-up lines that load it | Jibo DFU Mod Toolkit, Paskooter and contributors. Three of the files are modified versions of Jibo, Inc.'s startup screen | GPL-3.0 for the toolkit's work; the stock code inside keeps its owner's terms |
| Voice, animations, sounds, wake word, face and voice recognition, screen runtime | Jibo, Inc. | Proprietary |

Giving away the robot's software, or an image of it, would bring these terms into play.

## Learned from

No code from these is in our files. They taught us how Jibo works or how to get into him.

- **Recovery-mode research:** [fail0verflow](https://fail0verflow.com/blog/2018/shofel2/) (ShofEL2), Katherine Temkin (Fusée Gelée, [CVE-2018-6242](https://nvd.nist.gov/vuln/detail/CVE-2018-6242)), and devsparx and lordrafa ([the version for Jibo's chip](https://github.com/Jibo-Revival-Group/ShofEL2-for-T124-Jibo-Edition))
- **Jibo Revival Group projects:** [JiboAutoMod](https://github.com/Jibo-Revival-Group/JiboAutoMod), [Troposphere](https://github.com/Jibo-Revival-Group/Troposphere), [jibo.guide](https://github.com/Jibo-Revival-Group/jibo.guide), [BEach](https://github.com/Jibo-Revival-Group/BEach), [BEefy](https://github.com/Jibo-Revival-Group/BEefy), [rom-control](https://github.com/Jibo-Revival-Group/rom-control), [openjibo-haint](https://github.com/Jibo-Revival-Group/openjibo-haint)
- **Jibo, Inc.:** the original SDK, kept available in [OriginalSDK](https://github.com/Jibo-Revival-Group/OriginalSDK) and [jibo-cli](https://github.com/Jibo-Revival-Group/jibo-cli)

With thanks to Paskooter, ZaneThePython, KevinKor001, transcendentsoftware-jd, pasketti and everyone else in the Jibo Revival Group, and to the people who made Jibo.

## MIT license text

Applies to (A) Copyright (c) 2026 Jaked, and (B) the authors of Jibo-llm, whose repository carries no copyright line.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
