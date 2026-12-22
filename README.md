# Hum Like MJ · 哼唱编曲台

**[▶ 打开编曲台 · Open studio ↗](https://zkx835.github.io/hum-like-mj/)**

打开「工程文件 → 打开示例编曲」即可试听，无需麦克风。录音时请允许浏览器访问麦克风。

Try the example under 工程文件 without microphone access. Recording needs microphone permission.

Turn a hummed melody into a layered arrangement and export a WAV in the browser.

想到旋律时，先哼出来。录一条主旋律，给它换音色，再叠上低音和节奏。录音与工程留在浏览器里，试用示例无需麦克风。

![Hum Like MJ · 哼唱编曲台 · local preview](docs/preview.png)

## 本地运行 / Run locally

Python 3 · Chrome / Edge · Web Audio · IndexedDB

```sh
python -m http.server 8080 --bind 127.0.0.1 --directory dist
```

访问 http://127.0.0.1:8080，选「工程文件 → 打开示例编曲」，播放后导出 WAV。录音前请先保存现有工程。

Open http://127.0.0.1:8080 and choose the last item under 工程文件. Play the demo and export WAV. Save your work before replacing the arrangement.

## How it works

The recorder and file importer feed a monophonic pitch detector. `audio.js` builds phrases and mixes instrument samples. `studio.js` manages the timeline. `takes.js` keeps takes in IndexedDB so duplicate clips can share audio.

## 验证范围 / Verification

已在 Chrome 播放示例并检查导出文件的 RIFF/WAVE 标记与非空采样。

The demo played in Chrome and exported a WAV with nonzero sample data.

## 已知限制与下一步 / Limits and next steps

仅面向单声部输入。未测试实机麦克风或嘈杂环境的识别准确率。下一步用授权录音测八度偏差。

Designed for a single voice. Live microphone accuracy remains unmeasured. Next, evaluate octave errors on consented recordings.

## 开发与来源 / Development and credits

本项目采用 AI 辅助开发。截图或视频帧来自本地运行，展示数据仅用于演示。

AI coding tools assisted development. The preview comes from a local run with demo content.

See [sample sources and code notices](NOTICE.md). 本项目无名人声音模型。 No celebrity voice model is included.
