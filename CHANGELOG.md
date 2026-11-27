# Version history / 版本记录

## 2026-11-27 · Appliance state and segment outcomes / 设备状态与分段结果

- Mark washer and dryer door or cycle changes at the current video frame from the **设备状态** (Appliance state) menu. Each signal keeps its value until its next marker. Markers stay at their original frames when segments are edited.
- Save the markers in `result.appliance_events`. For episodes with markers, submission and JSON export also include `appliance_state` at each segment start. A marker on the start frame applies to that segment. Each signal starts as `unknown`.
- Set each caption's `type` to `success` or `fail` with one button. Segments without a saved type display as successful. Merging segments preserves a failure label if any selected segment is marked as failed.
- Subtask 播放器新增「设备状态」。门或运行进度发生变化时只标一次，状态会持续到同一信号的下一个点。分段 caption 新增成功／失败切换，默认成功。两项随草稿保存，提交和导出时写入 JSON。
- 兼容旧标注。无需迁移数据，更新代码后按原启动参数重启。验证覆盖 18 项 JavaScript 测试、49 项 Python 测试，以及 Chrome 中的段内打点、提交和回读。

## 2026-11-20 · Player controls and collection paths / 播放与合集路径

- Add `deploy.sh` for environment setup and foreground startup, with optional Linux user-service installation; document Quick Start, collection scanning, SSH access and upgrades.
- Show absolute collection paths and retain previously registered collection choices in fixed-root mode, preserving dataset IDs, output directories and dataset-scoped episode navigation.
- Default to 10-frame stepping; retain playing or paused state for buttons, holds and keyboard navigation. Crossing a segment updates the loop target.
- Seek by clicking or dragging the segment track, ruler or enlarged playhead. Shared boundary handles continue to edit adjacent segments; seeking preserves annotations.
- Share vocabulary choice across datasets and episodes within a browser, migrate legacy imports once, and use a single server default for all datasets.
- Update vocabulary caption selections in place so the caption list retains its scroll position and focused control, with draft saving and Undo/Redo preserved.
- 本地验证：17 项 JavaScript 测试、47 项 Python 测试通过；合成三视角视频的真实 Chrome 检查覆盖跳帧、长按、循环跨段、游标拖动、时间轴缩放滚动和边界编辑／撤销。

## 2026-11-19 · Dataset collections / 多合集与日期切换

- Add server-directory scanning, date previews and confirmation, refresh, per-type progress and read-only archiving.
- Isolate requests, labels, browser drafts, vocabularies and last-episode positions by dataset ID; preserve default outputs and migrate legacy browser keys once.
- Support indexed date roots and independently indexed episode directories. Retain offline entries and provide dataset switching when a dataset cannot load.
- 使用合成视频验证两日期切换、模拟提交、草稿／词表隔离、最近 episode 恢复和只读归档；33 项 Python 与 10 组 JavaScript 测试通过。


## 2026-11-19 · Caption vocabulary / Caption 闭集

- Add eight washing/drying caption choices to Subtask cards while retaining free text and Undo/Redo.
- Import/restore vocabulary JSON with per-dataset browser persistence, validation and non-destructive switching.
- Preserve the existing annotation JSON format. Fine action remains independent.
- 验证：24 项 Python 测试、9 组 JavaScript 测试通过；真实 Chrome 检查选择、自由编辑、撤销、导入、错误文件、草稿恢复、跨 episode、恢复默认和类型切换，导入后时间标签与高亮正常。

## 2026-11-19 · Navigation and source workflows / 导航与来源加载

- Four navigation buttons: sequential Previous/Next and annotation Previous/Next, which prioritize episodes without human submissions of the current type.
- Persist the selected source across episodes, automatically load it, and keep the dropdown synchronized with fallback results.
- Add Shift range selection, select-all, continuous batch merge, live episode status and stable dropdown scrolling.
- Use the noun-first caption rewrite prompt `subtask-diversify-2-noun-first`.
- Support optional deployment-local TempSeg-SFT-v1 predictions; internal prediction files are excluded from source control.
- 新版包含双向导航、跨 episode 来源记忆、批量合并、实时标注状态、下拉框滚动修复和名词优先改写。安装命令与数据格式沿用原版。
- Validation: 24 Python tests, eight JavaScript test files, and the standalone CLI import/help check passed.

## v0.2.0 · 2026-11-11

Browser annotation with optional AI caption assistance. This release includes all changes since the fixed `v0.1.0` snapshot.

本版加入可选的 AI 文字辅助，并汇总固定版 `v0.1.0` 之后的编辑、导航和复审改动。完整使用方法与模型配置见 [English README](README.md) / [中文说明](README.zh-CN.md)。

### Caption assistance / 文字辅助

- **Simplify / 精简整理:** deduplicate merged captions and summarize phases of one goal as an imperative subtask. Prompt: `subtask-simplify-2-imperative`.
- **Rewrite / 多样化改写:** vary sentence structure and equivalent nouns while preserving task facts. Prompt: `subtask-diversify-1`.
- Both use preview → optional manual edit → explicit Apply. Regenerate, cancel and Undo are available. Applying changes only the current caption and browser draft; boundaries and submitted records are unchanged. Submit separately after reviewing.
- 两个按钮仅用于 Subtask。精简整理用于合并后的阶段归纳，多样化改写用于指令句式和等义词变化。采用前检查对象、颜色、左右手、来源／目标、位置和成败；模型无法核对视频。
- Only the current caption and built-in examples are sent to the configured model. No video, original instruction, state or annotator name is sent. Manual annotation remains available without a model key. Requests are limited to two concurrent calls per process; failed or incomplete responses do not replace captions.

### Editing and collaboration / 编辑与协作

- Next episode prioritizes episodes without submitted human annotations of the current type and rechecks the server on each click. Model predictions and browser drafts count as zero human submissions.
- Human annotation counts and available sources refresh every 3 seconds while visible and on return, type changes and submission. Current edits and source selection are preserved. Episodes are not reserved, so independent submissions can still occur.
- **上一条** returns to the named annotator's most recent submitted episode and annotation type. Clicking a caption card seeks to its start.
- Red **人工复审** accepts a required anomaly note. Reports are episode-wide, saved separately and do not count as annotations or change the source instruction. Report resolution is not implemented.
- 优先未标注导航、实时人工计数、返回最近提交、点击卡片定位和异常复审均已纳入本版。顶部「使用说明」补充了署名、提交覆盖、草稿、多用户同步与 AI 文字辅助规则。

### Compatibility and upgrade / 兼容与升级

- Annotation JSON keeps the existing flat, independent `subtask` / `fine_action` records and continuous integer-frame intervals. No annotation migration is required.
- Keep using the same dataset and independent output directory. After updating the checkout, restart the server using the existing arguments. Keep the same browser origin to access existing local drafts.
- The standalone entry point remains `python full_server.py DATASET OUTPUT [--host HOST] [--port PORT]`, with localhost binding by default. Model configuration is optional and uses server-side environment variables; `.env.example` is supplied and real `.env` files are ignored by Git.
- 升级时沿用原数据与人工输出目录，重启服务。AI 建议只有人工采用后才进入草稿，只有提交后才成为服务器人工记录。

### Validation / 验证

- 19 Python tests and four JavaScript suites cover storage, navigation, review reports, caption modes, request failures, concurrency limits, preview, stale responses, adoption and Undo.
- Text-model sanity checks cover clothing transfer, equivalent toy names, failed handover and simplify-mode regression. Browser checks verify preview, caption-only adoption, fixed boundaries and Undo on an isolated test origin.
- 上述检查验证功能链路；AI 改写的事实正确性仍需人工复核。

## v0.1.0

Initial fixed release: synchronized multi-view playback, frame stepping with press-and-hold, playback marking, shared boundary dragging, caption editing, source loading, browser drafts and per-annotator submissions.

首个固定版包含多视角播放、可调帧步长与长按、播放打点、边界拖动、caption 编辑、来源加载、本地草稿和按标注人提交。历史快照保留在 `v0.1.0` 标签。
