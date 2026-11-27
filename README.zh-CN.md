# Embodied Data Annotation Editor

[English](README.md) | **简体中文**

版本说明：[2026-11-27 与版本历史](CHANGELOG.md)。

在浏览器里同步查看机器人多视角视频，把一条操作记录切成动作片段，为每段填写 caption。可从空白时间轴开始，也可以加载 FLORA 预标注或已有人工标注再修订。

![编辑器界面。左侧同步播放三个相机视角，右侧编辑分段 caption，底部时间轴可拖动分界线。](docs/images/editor-screenshot.png)

## Quick Start：一键部署

准备 **Python 3.10+、Git**，以及一份浏览器可播放的数据集：包含 `meta/info.json`、episode Parquet 索引和各相机独立 episode 视频，格式见下文。手动标注不需要 GPU、TempSeg 服务或模型 Key。

```bash
git clone https://github.com/14174/embodied-data-annotation-editor.git
cd embodied-data-annotation-editor
./deploy.sh /absolute/path/to/dataset "$PWD/annotations" --port 18080
```

把 `/absolute/path/to/dataset` 换成这台机器上已有数据集的绝对路径。脚本自动创建／复用 `.venv`、安装依赖并在当前终端启动服务。打开 [http://127.0.0.1:18080/editor](http://127.0.0.1:18080/editor)，按 `Ctrl+C` 停止。安装依赖需要包源访问；首次安装可用 `ANNOTATION_PYTHON=/path/to/python3.12 ./deploy.sh ...` 指定解释器。

**Linux 常驻服务：**同一条命令加 `--service`，安装、启用并重启当前用户的 systemd 服务。需要系统提供可用的 systemd 用户会话；macOS 使用上面的前台模式。

```bash
./deploy.sh /absolute/path/to/dataset "$PWD/annotations" --service --port 18080
./annotationctl platform status
./annotationctl platform logs
./annotationctl platform restart
./annotationctl platform stop
```

如需未登录时也随机器启动，由有权限的账号执行 `loginctl enable-linger "$USER"`。使用其他端口时，状态检查加 `--url http://127.0.0.1:实际端口`。

**自动扫描一个目录里的多个数据集：**增加 `--collection-root`，可与 `--service` 一起使用。扫描目录下应是一个个带索引的数据集子目录；初始数据集仍由第一个参数指定。

```bash
./deploy.sh /data/robot/datasets/20261120 "$PWD/annotations" \
  --collection-root /data/robot/datasets --port 18080
```

顶部显示合集绝对路径，可切回已登记合集。扫描发现未准备的数据只显示原因；共享长视频、Parquet 内嵌图像不由部署脚本自动转换。独立播放副本准备、SSH 快捷入口和可选模型推理见[详细工作流](docs/tempseg-workflow.zh-CN.md)。标注输出目录必须位于数据集及扫描目录之外，后续更新继续使用同一个输出目录，保留人工标注和合集登记。

**从另一台机器访问服务器：**服务默认监听服务器本机，客户端运行转发后打开上面的本机地址：

```bash
ssh -N -L 18080:127.0.0.1:18080 your-user@your-server
```

已有受信内网也可启动时加 `--host 0.0.0.0`，通过服务器地址访问。平台以姓名署名，没有账号认证。浏览器草稿和个人词表按访问地址保存在当前浏览器；个人词表跨数据集共用，不自动同步到其他机器，所有机器共用服务端默认词表。

**更新已有部署：**在工作区干净时 `git pull --ff-only`，再用原数据、输出、端口和扫描参数重新运行 `deploy.sh`；常驻部署保留 `--service`。刷新浏览器载入新前端。

## 怎么标注

1. **选择 episode、标注类型和来源。** 「顺序上一条／下一条」按编号切换；「标注上一条／下一条」按对应方向优先查找当前类型尚无人提交的 episode，并循环查找。其余都已标注时停留并提示，可用顺序按钮复标。来源选择会跨 episode 保留，切换后自动加载；缺少该来源时加载其他可用结果，下拉框与实际内容同步。模型预标注与草稿不计入人工提交。
2. **看视频、切片段。** 点击画面或按空格播放／暂停。点击「标注」或按 `M` 在当前帧切段。默认每步 10 帧，可修改步长，短按、长按 `−`／`＋` 或按左右方向键定位，保留原播放或暂停状态。点击或拖动底部分段条、刻度尺及放大的时间游标可精确定位；点击右侧分段卡片跳到起点。可展开状态曲线对照视频。
3. **调整边界和文字。** 拖动时间轴分界线，两侧片段一起更新。右侧可改 caption 和细粒度动作类别；支持 Shift 连选、全选和连续片段批量合并，合并后可撤销。
4. **保存结果。** 草稿自动保存在当前浏览器。填写标注人后提交，或导出 JSON。提交按 episode、标注人和类型区分，覆盖前会询问。
5. **标记异常并提交人工复审。** 点击「人工复审」，填写署名和必填的异常备注后提交。标记属于整条 episode，两种类型都能看到。每次提交独立保留，不修改原始指令、当前分段，也不增加人工标注数。异常条目不会自动从「下一条」排除；复审处理与解除标记尚未实现。

来源下拉框旁显示当前类型的人工标注数，页面可见时每 3 秒同步，回到页面、切换类型和提交后也更新。刷新只更新数字与可加载来源，保留当前编辑和来源选择。「标注上一条／下一条」每次点击实时查询服务器；展开 episode 下拉框时暂停改写选项，避免列表滚动位置跳动。episode 不占用：两人在提交前已打开同一条时，仍可各自独立提交。

点击顶部「使用说明」查看署名与“登录”、提交覆盖、标注建议、快捷键、多人同步和草稿恢复规则。打开说明会暂停视频，保留当前标注。

## 多合集与日期数据集

当前 H100 部署将合集固定为 `/data1/huggingface/raw_data`，启动及页面打开时自动扫描，可见页面每 30 秒刷新，点击“刷新数据集”可立即发现新上传日期。准备好的播放副本自动关联，待准备数据说明原因；已有推理结果、人工输出目录和数据集 ID 保留。固定模式下不显示“添加数据合集”，已登记的其他合集和原有数据集仍可从下拉框切换。合集选项及下方信息展示服务器绝对路径。部署参数见[可复用工作流](docs/tempseg-workflow.zh-CN.md)。下文手动添加流程适用于未配置固定目录的其他部署。

启动命令保持不变，原数据集显示在“原有数据集”中，人工标注仍写原输出目录。顶部点击“添加数据合集”，填写服务器绝对目录，扫描后勾选日期并确认。随后按“数据合集 → 日期数据集 → episode”切换；当前草稿先保存，返回时恢复最近 episode。

```text
/data/laundry/
├── 2026-11-18/
│   ├── episode_000000/meta/info.json
│   └── episode_000003/meta/info.json
└── 2026-11-19/meta/info.json
```

日期根目录可直接使用下文索引格式；若按 episode 子目录组织，每个数字编号目录需有独立索引，且只含一条轨迹，各目录帧率相同。仅有 MP4 而无元信息的目录会显示不可用原因，原始数据不会被转换或修改。

- “刷新数据集”登记新发现的可用日期，失联日期继续保留；不切换当前页面。只扫描合集直属目录。
- 日期框显示当前标注类型已标 episode 数；“设为只读”禁止服务器写入，可取消归档，已有标注和导出保留。
- 登记与归档状态写在 `OUTPUT/.dataset-collections.json`；新增人工结果写在 `OUTPUT/collections/<合集ID>/<日期>/episode_XXXXXX/`。请保留这些文件以便重启恢复。
- 草稿、来源偏好和最近 episode 使用稳定数据集 ID 隔离；词表在当前浏览器全局共用。旧草稿与当前数据集的旧词表自动迁移一次。每次请求明确选择数据集，多用户切换互不影响。
- 每日期可在根目录提供 `flora-sft-v1.json`，缺少时不显示该模型。所有数据集统一使用 `static/caption-vocabulary.json` 作为默认词表，不再从日期目录读取词表。

## 设备状态与分段结果

在 Subtask 页面把播放头移到状态变化的那一帧，点「设备状态」，选择洗衣机或烘干机新的门状态或运行进度。点击已有状态点可回到该帧修改或删除。每个信号独立生效，首次打点前为未知。例如第 120 帧标开门、第 420 帧标关门，第 120～419 帧为开，第 420 帧起为关。拖动分段边界时，状态点仍留在原帧。

提交和导出的 JSON 在 `result.appliance_events` 保存状态点，每条包含 `frame_index`、`signal`、`value`。有状态点的 episode 会为每段同时写入起始帧生效的 `appliance_state`。

每段 caption 旁有「成功／失败」按钮，点击即可切换。新分段和缺少该字段的旧标注默认成功，提交和导出时写入 `type: "success"` 或 `type: "fail"`。一段中只有部分失败时，可先按现有方式切出该片段。

## Caption 闭集与自由输入

Subtask 每段新增标准 caption 下拉框，内置洗衣＋烘干的 8 条英文原文。选择后填入英文，仍可自由修改；不匹配当前词表时显示“自定义”。同一选项可重复使用，选择可撤销，不改变时间边界。

顶部可导入 JSON 词表或恢复默认。导入结果在当前浏览器全局保存，跨数据集、跨 episode 使用；恢复默认同样全局生效。其他浏览器和机器使用统一服务端默认词表，个人导入内容不自动同步。更换词表保留已有 caption；Fine action 继续自由标注。

默认文件和导入格式见 [static/caption-vocabulary.json](static/caption-vocabulary.json)：顶层包含 `id`、`name`、`version`（字符串）和非空 `items`；每项包含唯一的 `id`、`caption` 和可选 `label_zh`。caption 不可重复，文件不超过 1 MB。团队统一默认词表可通过替换部署文件更新，已导入个人词表的浏览器需点“恢复默认”。保存的标注仍使用原来的 `caption` 字段。

## Caption 文字辅助（可选）

配置模型服务后，Subtask 卡片提供两个独立按钮：

| 按钮 | 用途 |
| --- | --- |
| **精简整理** | 去掉合并文本的重复，把同一对象、同一目标下的动作阶段归纳成简洁的指令式 subtask。 |
| **多样化改写** | 调整句式和可靠的同义词，如 `stuffed toy` → `plush toy`、`T-shirt` → `tee`，保留任务事实。 |

先对照视频确认分段范围，再点击按钮。弹窗同时展示原文和生成建议，可以手动修改，也可以点「重新生成／换一种表达」。确认后点「采用建议」才替换该段 caption，保存到浏览器草稿，支持撤销；完成复核后仍需提交。取消、关闭或请求失败不会替换原文，两种操作都不修改时间边界或自动提交。Fine action 暂不提供这两个按钮。

改写后检查对象、颜色、左右手、位置关系和成败。basket、tray、bin 属于不同类别，不能当同义词替换。合并文本如果已经进入下一对象或目标，要重新检查区间，不能只删掉这部分文字。模型只看到文本，不能核对视频，建议可能遗漏或改错事实。

仅向配置的模型发送当前 caption 文本及内置提示示例，不发送视频、原始任务指令、state 或署名。只有点击按钮才会调用模型；不配置模型也能继续手动标注。

## 运行

H100 平台自启、数据准备、TempSeg 推理与预标注导入，见[可复用工作流](docs/tempseg-workflow.zh-CN.md)。数据机可运行 `./h100ctl open --browser`；H100 项目内统一使用 `./annotationctl`。

需要 Python 3.10 或更新版本。

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python full_server.py /path/to/dataset ./annotations
```

打开 [http://127.0.0.1:8000/editor](http://127.0.0.1:8000/editor)。输出目录应位于数据集目录之外。服务默认监听本机；标注人姓名用于署名，服务未提供账号认证。

在已有受信内网环境部署时，可使用 `--host 0.0.0.0 --port 8000`，通过网络或反向代理管理访问。

### 配置文本模型

复制 [.env.example](.env.example) 为不纳入 Git 的 `.env`，填写自己的 Key，然后在启动前加载：

```sh
cp .env.example .env
# 编辑 .env，填写 ANNOTATION_LLM_API_KEY。
set -a
. ./.env
set +a
python full_server.py /path/to/dataset ./annotations
```

服务读取进程环境变量，不会自动加载 `.env`。

| 变量 | 含义／默认值 |
| --- | --- |
| `ANNOTATION_LLM_API_KEY` | 服务端模型 Key；未设置时读取 `DASHSCOPE_API_KEY`。 |
| `ANNOTATION_LLM_BASE_URL` | 以 `/v1` 结尾的聊天接口地址；依次回退到 `DASHSCOPE_BASE_URL`、`https://dashscope.aliyuncs.com/compatible-mode/v1`。 |
| `ANNOTATION_LLM_MODEL` | 模型名称，默认 `qwen3.8-max`。 |

当前请求使用 `/chat/completions`、`response_format: json_object` 和 Qwen 的 `enable_thinking: false`。其他服务需要支持这些字段，或调整 [caption_assist.py](caption_assist.py) 中的请求。Key 仅由服务端使用。未配置、繁忙、超时或返回格式错误时会在弹窗提示，保留原文。每个服务进程最多同时调用两条，单次请求超时为 60 秒。

## 数据格式

下面用一条 **2 秒、30 fps、60 帧、两个相机视角**的 episode 举例。编辑器读取带相机索引的 LeRobot v3 风格目录，每个 MP4 对应一个视角的一条完整 episode。编号从 `0` 开始。

### 目录结构

```text
example_dataset/
├── meta/
│   ├── info.json
│   └── episodes/
│       └── chunk-000/file-000.parquet
├── videos/
│   ├── observation.images.scene/
│   │   └── chunk-000/file-000.mp4
│   └── observation.images.left_wrist/
│       └── chunk-000/file-000.mp4
├── data/                              # 可选，状态曲线数据
│   └── chunk-000/file-000.parquet
└── output/                            # 可选，已有预标注
    └── flora/episode_000000/caption.json
```

### 1. 数据集配置 · `meta/info.json`

```json
{
  "fps": 30,
  "video_path": "videos/{video_key}/chunk-{chunk_index:03d}/file-{file_index:03d}.mp4",
  "data_path": "data/chunk-{chunk_index:03d}/file-{file_index:03d}.parquet"
}
```

路径模板中的 `video_key` 来自相机列表，`chunk_index` 和 `file_index` 来自下面的 episode 索引。状态文件和视频使用各自的索引。

### 2. Episode 索引 · `meta/episodes/chunk-000/file-000.parquet`

下方 JSON 展示 **Parquet 的一行**，每个键都是独立列。两个 `viewer/*_json` 字段存的是 JSON **字符串**，写入 Parquet 前先用 `json.dumps()` 序列化。

```json
{
  "episode_index": 0,
  "length": 60,
  "tasks": ["把方块放进托盘"],
  "viewer/cameras_json": "[\"observation.images.scene\", \"observation.images.left_wrist\"]",
  "videos/observation.images.scene/chunk_index": 0,
  "videos/observation.images.scene/file_index": 0,
  "videos/observation.images.scene/from_timestamp": 0.0,
  "videos/observation.images.scene/to_timestamp": 2.0,
  "videos/observation.images.left_wrist/chunk_index": 0,
  "videos/observation.images.left_wrist/file_index": 0,
  "videos/observation.images.left_wrist/from_timestamp": 0.0,
  "videos/observation.images.left_wrist/to_timestamp": 2.0,
  "viewer/signals_json": "{\"observation.state\": {\"shape\": [2], \"names\": [\"gripper_x\", \"gripper_width\"]}}",
  "data/chunk_index": 0,
  "data/file_index": 0
}
```

`length` 是帧数，视频时间戳以秒为单位，范围是 `0` 到 `length / fps`。每个相机分别填写四个 `videos/<camera>/...` 字段。`tasks` 可选，页面显示列表中的第一项。没有状态数据时，可省略 `viewer/signals_json` 和两个 `data/*` 索引列。

### 3. 状态曲线（可选） · `data/chunk-000/file-000.parquet`

每帧一行。这个例子有 60 行，`frame_index` 为 `0–59`；每行 `observation.state` 有两个值，分别对应上面的 `gripper_x` 和 `gripper_width`。

| episode_index | frame_index | observation.state |
| ---: | ---: | --- |
| 0 | 0 | `[0.12, 0.08]` |
| 0 | 1 | `[0.13, 0.08]` |
| 0 | … | … |
| 0 | 59 | `[0.31, 0.04]` |

### 4. 预标注（可选） · `output/flora/episode_000000/caption.json`

```json
{
  "fps": 30,
  "result": {
    "segments": [
      {"start_frame": 0, "end_frame": 30, "caption": "夹起方块"},
      {"start_frame": 30, "end_frame": 60, "caption": "把方块放进托盘"}
    ]
  }
}
```

区间采用 `[start_frame, end_frame)`。第一段覆盖第 0–29 帧，第二段覆盖第 30–59 帧，末尾边界写 `60`。各段连续覆盖整条 episode；预标注帧率不同时，编辑器按时间换算到视频帧率。

人工提交写到启动命令指定的独立目录，例如 `annotations/episode_000000/subtask/<标注人姓名的哈希>.json`。`fine_action` 类型保存到同级的 `fine_action/` 目录。

异常备注独立保存到 `annotations/episode_000000/review_flags/<report-id>.json`，包含状态、署名、标注类型、备注、提交时间和服务器读取的原始指令快照。

## 可选的 SFT 预标注

部署时可将模型结果放在 `static/flora-sft-v1.json`，Subtask 来源下拉框会出现「TempSeg-SFT-v1 推理结果」。文件结构如下；数值应与对应 episode 一致，区间使用 `[start_frame, end_frame)`。缺少文件时其他标注功能照常使用。内部推理结果不随源码发布。

```json
{"source_annotation":"TempSeg-SFT-v1","episodes":[{"episode_index":0,"source_annotation":"TempSeg-SFT-v1","annotation_type":"subtask","fps":30,"frame_count":60,"result":{"segments":[{"start_frame":0,"end_frame":60,"caption":"Place the block in the tray"}]}}]}
```

## 测试

```sh
python -m pip install -r requirements-dev.txt
python -m unittest discover -s tests
node --test tests/*.test.mjs
```
