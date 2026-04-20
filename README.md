# Blackboard / 网课页面实时转写

这个项目现在采用下面这套结构：

- 浏览器插件负责抓取当前标签页音频
- 本地 Python 服务负责用 Whisper 离线转写
- 插件弹窗实时显示字幕和课堂笔记

这样做的好处是：

- 不依赖 OpenAI API Key
- 不按分钟收费
- 不要求页面里必须能直接找到 `video` 标签
- Blackboard、iframe 播放器、网课平台都更容易工作

## 项目文件

```text
manifest.json             扩展配置
background.js             扩展状态管理与消息中转
offscreen.html            隐藏页面
offscreen.js              标签页音频捕获与分片上传
content.js                页面结构检查
popup.html                弹窗界面
popup.js                  弹窗逻辑
local_whisper_server.py   本地 Whisper 服务
requirements.txt          Python 依赖
start_local_whisper.bat   Windows 一键启动脚本
```

## 本地服务安装

### 方式一：一键启动

双击运行：

`start_local_whisper.bat`

它会自动：

1. 创建 `.venv`
2. 安装依赖
3. 启动本地服务 `http://127.0.0.1:8765`

### 方式二：手动启动

```powershell
python -m venv .venv
.venv\Scripts\activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python local_whisper_server.py
```

## 可选环境变量

你可以在启动前设置这些变量：

- `WHISPER_MODEL`
  可选如 `tiny`、`base`、`small`、`medium`
- `WHISPER_DEVICE`
  可选如 `auto`、`cpu`、`cuda`
- `WHISPER_COMPUTE_TYPE`
  可选如 `int8`、`float16`
- `WHISPER_PORT`
  默认 `8765`

默认配置是：

- `model=small`
- `device=cpu`
- `compute_type=int8`

## 首次运行说明

首次启动本地服务时，`faster-whisper` 会下载模型文件，这一步需要联网。下载完成后，后续就可以离线识别了。

## 扩展安装

1. 打开 `edge://extensions/`
2. 开启开发者模式
3. 点击“加载已解压的扩展”
4. 选择本项目目录
5. 修改代码后记得点“重新加载”

## 使用步骤

1. 先启动本地 Python 服务
2. 打开 Blackboard 或网课页面，并开始播放音频
3. 点击扩展图标
4. 本地服务地址保持 `http://127.0.0.1:8765`
5. 点击“检查本地服务”
6. 点击“开始实时转写”
7. 字幕会实时出现在“实时字幕”
8. 带时间戳的内容会同步出现在“课堂笔记”

## 参数建议

- 分片时长：`8000`
  平衡实时性和准确率
- 语言：`zh`
- 课堂提示词：
  填课程名称、老师姓名、专业术语、英文缩写，会更稳

## 常见问题

### 1. 页面里显示 `video=0`，还能用吗？

能。当前方案抓的是“标签页输出音频”，不是页面里的 DOM 视频标签。

### 2. 为什么第一次启动慢？

因为本地 Whisper 模型会先下载。

### 3. 为什么 CPU 占用高？

离线识别本来就比较吃资源。可以尝试：

- 把模型改成 `base`
- 使用更长的分片时长
- 如果有 NVIDIA 显卡，尝试 `WHISPER_DEVICE=cuda`
  这需要本机正确安装匹配版本的 CUDA 运行库；如果出现 `cublas64_12.dll` 缺失，就先改回 `cpu`

### 4. 为什么没有字幕？

先检查这几项：

- 本地服务是否已启动
- 插件里“检查本地服务”是否成功
- Blackboard 页面是否真的在播放声音
- 浏览器是否允许标签页音频捕获

## 当前实现说明

“课堂笔记”目前是带时间戳的滚动整理文本，不是 AI 总结版笔记。这样可以保证完全不依赖大模型，也不会额外收费。
