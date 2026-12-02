import { splitAt, moveBoundary, mergeAt, mergeSelected } from './segments.mjs?v=20';
import {validateVocabulary} from './caption-vocabulary.mjs?v=1';
import {migrateLegacyWorkspace, mountCollections} from './collections.mjs?v=3';
import {applianceSignals, applianceStateAt, upsertApplianceEvent} from './appliance-state.mjs?v=1';

const $ = id => document.getElementById(id);
const colors = ['#5a95d4', '#5eaf94', '#9e89db', '#d18c77', '#baa265'];
const pageDataset = new URLSearchParams(location.search).get('dataset');
const pageEpisode = new URLSearchParams(location.search).get('episode');
function apiUrl(path) {
  const url = new URL('/editor-api/' + path, location.origin);
  if (pageDataset !== null) url.searchParams.set('dataset', pageDataset);
  if (pageEpisode !== null) url.searchParams.set('episode', pageEpisode);
  return url;
}
const api = async (path, options) => {
  const response = await fetch(apiUrl(path), {cache:'no-store', ...options});
  if (!response.ok) {
    const {detail} = await response.json().catch(() => ({}));
    const message = typeof detail === 'string' ? detail : detail?.message;
    throw Object.assign(new Error(message || response.statusText), {status:response.status, detail});
  }
  return response.json();
};
let info, preset, signals, collectionControls;
let modelPreset = null, modelSourceWarning = '';
let captionVocabulary = null, vocabularyBusy = false;
let selectedSource = 'blank';
let segments = [], past = [], future = [], submitted = [];
let applianceEvents = [], applianceFrame = 0;
let author = '', kind = 'subtask', source = null, videos = [], active = -1, zoom = 1, drag = null;
let loading = false, saving = false;
let navigationPending = false;
let humanAnnotationCount = 0, annotationRead = 0;
let reviewFlags = [], reviewRead = 0, reviewSaving = false;
let assistTarget = null, assistRequest = 0;
let selectedSegments = new Set();
let selectionAnchor = null;
let episodeStatuses = new Map(), episodeStatusKind = null, episodeStatusRead = 0, episodeStatusFailed = false;
const master = () => videos[0];
const duration = () => info.frame_count / info.fps;
const frame = () => Math.min(info.frame_count - 1, Math.floor((master()?.currentTime || 0) * info.fps + 0.0001));
const seconds = f => (f / info.fps).toFixed(2);
const percent = f => f / info.frame_count * 100 + '%';
const draftKey = (selection = selectedSource) => JSON.stringify(['annotation-editor-workspace', (info.dataset_id || info.dataset_name), info.episode_index, kind, selection]);
const previousDraftKey = () => JSON.stringify(['annotation-editor-workspace', (info.dataset_id || info.dataset_name), info.episode_index, kind]);
const sourcePreferenceKey = () => JSON.stringify(['annotation-editor-source', (info.dataset_id || info.dataset_name), kind]);
const legacyDraftKey = name => JSON.stringify(['annotation-editor', (info.dataset_id || info.dataset_name), info.episode_index, name, kind]);
const blank = () => [{start_frame:0, end_frame:info.frame_count, caption:'', category:''}];
const snapshot = () => ({segments:structuredClone(segments), applianceEvents:structuredClone(applianceEvents), source, selectedSource});
function sourceChoice(value) {
  if (value === 'FLORA') return 'flora';
  if (/^TempSeg-SFT-v\d+(?:-epoch\d+)?$/.test(value)) return 'model:' + value.toLowerCase();
  return value ? 'person:' + value : 'blank';
}
const modelChoice = () => sourceChoice(modelPreset?.source_annotation || 'TempSeg-SFT-v1');
function modelRecord(data) {
  if (data === null) return null;
  if (!/^TempSeg-SFT-v\d+(?:-epoch\d+)?$/.test(data?.source_annotation) || !Array.isArray(data.episodes))
    throw Error('模型来源或结果格式无效');
  const matches = data.episodes.filter(row => row.episode_index === info.episode_index);
  if (!matches.length) return null; // Partial inference bundles need no preset for other episodes.
  const record = matches[0];
  if (matches.length !== 1 || record.source_annotation !== data.source_annotation ||
      record.annotation_type !== 'subtask' || record.fps !== info.fps || record.frame_count !== info.frame_count ||
      !Array.isArray(record.result?.segments) || !record.result.segments.length)
    throw Error('模型结果与当前视频不一致');
  let end = 0;
  for (const s of record.result.segments) {
    if (!Number.isInteger(s.start_frame) || !Number.isInteger(s.end_frame) ||
        s.start_frame !== end || s.end_frame > info.frame_count || s.start_frame >= s.end_frame ||
        typeof s.caption !== 'string' || (s.category !== undefined && typeof s.category !== 'string'))
      throw Error('模型分段存在空隙、重叠或无效边界');
    end = s.end_frame;
  }
  if (end !== info.frame_count) throw Error('模型分段未覆盖视频末尾');
  return record;
}
function previousDraft() {
  for (const key of [previousDraftKey(), legacyDraftKey(author), legacyDraftKey('')]) {
    const value = localStorage.getItem(key);
    if (value) return {draft:JSON.parse(value), key};
  }
  return null;
}
function sourceDraft(selection) {
  const value = localStorage.getItem(draftKey(selection));
  if (value) return JSON.parse(value);
  const old = previousDraft();
  if (!old || sourceChoice(old.draft.source) !== selection) return null;
  localStorage.setItem(draftKey(selection), JSON.stringify(old.draft));
  localStorage.removeItem(old.key);
  return old.draft;
}
const status = text => { $('save-status').textContent = text; };
function warn(text = '') {
  $('notice').hidden = !text;
  $('notice').textContent = text;
}
function persist() {
  try {
    localStorage.setItem(draftKey(), JSON.stringify(snapshot()));
    if (info.dataset_id) localStorage.setItem(JSON.stringify(['annotation-editor-position',info.dataset_id]),JSON.stringify({episode:info.episode_index}));
    status('本地草稿已保存');
    return true;
  } catch {
    status('本地草稿保存失败');
    return false;
  }
}

const vocabularyKey = () => JSON.stringify(['annotation-editor-vocabulary-global', 'subtask']);
const legacyVocabularyKey = () => JSON.stringify(['annotation-editor-vocabulary', (info.dataset_id || info.dataset_name), 'subtask']);
async function defaultVocabulary() {
  if (info.dataset_id) {
    const value = await api('vocabulary');
    return value === null ? null : validateVocabulary(value);
  }
  const response = await fetch('/editor-static/caption-vocabulary.json', {cache:'no-store'});
  if (!response.ok) throw Error('默认词表读取失败');
  return validateVocabulary(await response.json());
}
function updateVocabularyControls() {
  $('vocabulary-bar').hidden = kind !== 'subtask';
  $('vocabulary-name').textContent = captionVocabulary
    ? captionVocabulary.name + ' · v' + captionVocabulary.version + ' · ' + captionVocabulary.items.length + ' 项'
    : '未设置词表，可自由标注或导入';
  for (const id of ['vocabulary-import','vocabulary-reset','vocabulary-file']) {
    $(id).disabled = vocabularyBusy || loading || saving || !!drag;
  }
}
async function initializeVocabulary() {
  let message = '';
  try {
    let stored = localStorage.getItem(vocabularyKey());
    if (stored === null) {
      const legacy = localStorage.getItem(legacyVocabularyKey());
      if (legacy) {
        const migrated = validateVocabulary(JSON.parse(legacy));
        localStorage.setItem(vocabularyKey(), JSON.stringify(migrated));
        stored = JSON.stringify(migrated);
      }
    }
    const value = stored === null ? null : JSON.parse(stored);
    captionVocabulary = value === null ? await defaultVocabulary() : validateVocabulary(value);
  } catch {
    try {
      captionVocabulary = await defaultVocabulary();
      message = '已加载默认词表；浏览器保存的词表暂不可用。';
    } catch {
      captionVocabulary = null;
      message = '词表读取失败，可继续自由标注，也可导入词表。';
    }
  }
  $('vocabulary-feedback').textContent = message;
  updateVocabularyControls();
}
function activateVocabulary(value, reset = false) {
  const next = value === null ? null : validateVocabulary(value);
  // A null marker selects the live server default and prevents old dataset imports resurfacing.
  localStorage.setItem(vocabularyKey(), JSON.stringify(reset ? null : next));
  captionVocabulary = next;
  render();
}
async function importVocabularyFile(file) {
  if (!file || vocabularyBusy || loading || saving || drag) return;
  vocabularyBusy = true;
  updateVocabularyControls();
  try {
    if (file.size > 1024 * 1024) throw Error('词表文件请控制在 1 MB 以内');
    activateVocabulary(JSON.parse(await file.text()));
    $('vocabulary-feedback').textContent = '词表已全局选用并保存在当前浏览器，切换数据集继续使用，已有 caption 保持原文。';
  } catch (error) {
    $('vocabulary-feedback').textContent = '导入失败：' + error.message;
  } finally {
    vocabularyBusy = false;
    $('vocabulary-file').value = '';
    updateVocabularyControls();
  }
}
async function resetVocabulary() {
  if (vocabularyBusy || loading || saving || drag) return;
  vocabularyBusy = true;
  updateVocabularyControls();
  try {
    activateVocabulary(await defaultVocabulary(), true);
    $('vocabulary-feedback').textContent = '已恢复默认词表，已有 caption 保持原文。';
  } catch (error) {
    $('vocabulary-feedback').textContent = '恢复失败：' + error.message;
  } finally {
    vocabularyBusy = false;
    updateVocabularyControls();
  }
}
function syncCaptionChoice(choice, caption) {
  choice.value = captionVocabulary.items.find(item => item.caption === caption)?.id || '';
  choice.options[0].text = caption ? '自定义（也可选择标准 caption）' : '选择标准 caption，或在下方自由输入';
  choice.title = caption || '选择后填入英文原文，不改变分段';
}

function switchEpisode(value, targetKind = kind) {
  if (saving || loading || drag) return;
  if (!persist()) {
    $('dataset').value = String(info.episode_index);
    warn('当前草稿保存失败，已保留在页面中。请导出 JSON 后再切换。');
    return;
  }
  const url = new URL(location.href);
  if (info.episodes) url.searchParams.set('episode', value);
  else url.port = value;
  url.searchParams.set('kind', targetKind);
  location.href = url.href;
}

function updateNavigationButtons() {
  const count = info.episodes?.length || 0;
  const position = info.episodes?.findIndex(row => row.episode_index === info.episode_index) ?? -1;
  const blocked = saving || loading || !!drag || navigationPending;
  $('previous-in-order').disabled = blocked || position <= 0;
  $('next-in-order').disabled = blocked || position < 0 || position >= count - 1;
  $('previous-annotation').disabled = blocked || count < 2;
  $('next-annotation').disabled = blocked || count < 2;
}

function sequentialEpisode(direction) {
  if (saving || loading || drag || navigationPending || !info.episodes) return;
  const position = info.episodes.findIndex(row => row.episode_index === info.episode_index);
  if (position < 0) return;
  const target = info.episodes[position + direction];
  if (target) switchEpisode(target.episode_index);
}

async function nextEpisode(direction = 1) {
  if (saving || loading || drag || navigationPending || !info.episodes) return;
  const requestedKind = kind;
  navigationPending = true;
  updateNavigationButtons();
  try {
    const next = await api('next-episode?' + new URLSearchParams({kind, direction}));
    if (kind !== requestedKind) return;
    if (next.episode_index === null) warn('没有其他 episode 可切换。');
    else if (!next.unannotated) warn('其余 episode 的当前类型都已有人工标注，可用顺序跳转复标。');
    else switchEpisode(next.episode_index);
  } catch (error) {
    warn('读取标注跳转目标失败：' + error.message);
  } finally {
    navigationPending = false;
    updateNavigationButtons();
  }
}
function seek(target) {
  target = Math.max(0, Math.min(info.frame_count - 1, target));
  const time = (target + 0.001) / info.fps;
  videos.forEach(video => { if (video.readyState) video.currentTime = time; });
  updatePlayback(target);
}
function frameStep() {
  const value = $('frame-step').valueAsNumber;
  const limit = Math.max(1, info.frame_count - 1);
  return Number.isFinite(value) ? Math.max(1, Math.min(limit, Math.trunc(value))) : 1;
}
function stepFrames(direction) {
  if (!master()?.readyState) return;
  const target = Math.max(0, Math.min(info.frame_count - 1, frame() + direction * frameStep()));
  master().loopSegment = segments.find(segment => segment.start_frame <= target && target < segment.end_frame);
  seek(target);
}
function wireFrameButton(button, direction) {
  let delay, interval, pointerId, repeated = false;
  const stop = event => {
    if (event.pointerId !== undefined && event.pointerId !== pointerId) return;
    clearTimeout(delay);
    clearInterval(interval);
    pointerId = undefined;
  };
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointerId !== undefined) return;
    repeated = false;
    pointerId = event.pointerId;
    button.setPointerCapture(pointerId);
    delay = setTimeout(() => {
      repeated = true;
      stepFrames(direction);
      interval = setInterval(() => stepFrames(direction), 110);
    }, 350);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
    button.addEventListener(type, stop);
  }
  window.addEventListener('blur', stop);
  button.addEventListener('contextmenu', event => event.preventDefault());
  button.addEventListener('click', event => {
    if (event.detail === 0 || !repeated) stepFrames(direction);
    repeated = false;
  });
}
function selectSegment(index) {
  const segment = segments[index];
  if (!segment || !master()?.readyState || drag) return;
  master().loopSegment = segment;
  seek(segment.start_frame);
}
function change(next, nextSource = source, previous = snapshot(), nextApplianceEvents = applianceEvents) {
  if (next === segments && nextSource === source && nextApplianceEvents === applianceEvents) return;
  past.push(previous);
  future = [];
  segments = next;
  applianceEvents = nextApplianceEvents;
  source = nextSource;
  selectedSource = sourceChoice(source);
  selectedSegments.clear();
  selectionAnchor = null;
  persist();
  render();
}
function restore(from, to) {
  if (loading || saving || drag || !from.length) return;
  const previousSource = source;
  to.push(snapshot());
  ({segments, applianceEvents = [], source} = from.pop());
  selectedSource = sourceChoice(source);
  selectedSegments.clear();
  selectionAnchor = null;
  persist();
  if (source !== previousSource) {
    try { localStorage.setItem(sourcePreferenceKey(), selectedSource); }
    catch { warn('来源选择保存失败，切换 episode 后可能需要重新选择。'); }
    sourceChoices();
  }
  render();
}
function updatePlayback(at = frame(), force = false) {
  const index = segments.findIndex(s => s.start_frame <= at && at < s.end_frame);
  $('clock').textContent = seconds(at) + ' / ' + duration().toFixed(2) + ' s';
  $('frame-info').textContent = '帧 ' + at + ' / ' + (info.frame_count - 1);
  $('scrub').value = at;
  $('playhead').style.left = percent(at);
  if (index === active && !force) return;
  const changed = index !== active;
  active = index;
  $('caption-preview').textContent = segments[index]?.caption || '当前区间尚无 caption';
  document.querySelectorAll('[data-segment]').forEach(el => el.classList.toggle('active', Number(el.dataset.segment) === index));
  const list = $('segment-list');
  const card = list.children[index];
  if (changed && card && $('follow').checked && !drag && !list.contains(document.activeElement)) {
    const bounds = list.getBoundingClientRect();
    const row = card.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
  }
}
function tick() {
  const video = master();
  if (video && !video.paused) {
    const loop = video.loopSegment;
    if ($('loop').checked && loop && video.currentTime >= loop.end_frame / info.fps) seek(loop.start_frame);
    for (const follower of videos.slice(1)) {
      if (!follower.seeking && follower.readyState >= 2 && Math.abs(follower.currentTime - video.currentTime) > .12) {
        follower.currentTime = video.currentTime;
      }
    }
  }
  const at = frame();
  updatePlayback(at);
  if (at !== lastSignalFrame) drawSignals(at);
  requestAnimationFrame(tick);
}
function setVideoPlaybackRate(video, rate) {
  video.defaultPlaybackRate = rate;
  video.playbackRate = rate;
}
function mountVideos() {
  const playbackRate = Number($('speed').value);
  const labels = {scene:'场景 / SCENE', left_wrist:'左腕 / LEFT WRIST', right_wrist:'右腕 / RIGHT WRIST'};
  const rank = ['left_wrist', 'scene', 'right_wrist'];
  const suffix = key => key.split('.').at(-1);
  const cams = [...info.cameras].sort((a,b) => rank.indexOf(suffix(a)) - rank.indexOf(suffix(b)));
  videos = cams.map(key => {
    const view = document.createElement('div');
    view.className = 'view';
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    setVideoPlaybackRate(video, playbackRate);
    video.addEventListener('loadedmetadata', () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        view.style.setProperty('--camera-ratio',video.videoWidth / video.videoHeight);
        const totalRatio = videos.reduce((sum,camera) => sum +
          (camera.videoWidth > 0 && camera.videoHeight > 0 ? camera.videoWidth / camera.videoHeight : 4/3),0);
        $('workspace').style.setProperty('--camera-total-ratio',totalRatio);
      }
    });
    video.src = apiUrl('video?' + new URLSearchParams({camera:key}));
    video.addEventListener('click', togglePlay);
    video.addEventListener('error', () => warn('无法读取相机 ' + key + ' 的视频'));
    const label = document.createElement('div');
    label.className = 'view-label';
    label.textContent = labels[suffix(key)] || suffix(key);
    view.append(video,label);
    $('views').append(view);
    return video;
  });
  const leader = master();
  leader.addEventListener('play', () => {
    $('play').textContent = '❚❚';
    $('play').setAttribute('aria-label', '暂停');
  });
  leader.addEventListener('pause', () => {
    $('play').textContent = '▶';
    $('play').setAttribute('aria-label', '播放');
    videos.slice(1).forEach(video => video.pause());
  });
  leader.addEventListener('ended', () => {
    if ($('loop').checked && leader.loopSegment) {
      seek(leader.loopSegment.start_frame);
      togglePlay();
    }
  });
}
async function togglePlay() {
  const leader = master();
  if (!leader) return;
  if (!leader.paused) {
    videos.forEach(video => video.pause());
    return;
  }
  if (leader.ended) seek(0);
  leader.loopSegment = segments.find(s => s.start_frame <= frame() && frame() < s.end_frame);
  const time = leader.currentTime;
  const requests = videos.map(video => {
    if (video !== leader && video.readyState) video.currentTime = time;
    return video.play();
  });
  if ((await Promise.allSettled(requests)).some(result => result.status === 'rejected')) {
    videos.forEach(video => video.pause());
    warn('播放启动失败，请刷新后重试。');
  }
}
function positionBlocks() {
  const track = $('segments-track');
  const blocks = track.querySelectorAll('.block');
  const handles = track.querySelectorAll('.boundary');
  segments.forEach((s,i) => {
    blocks[i].style.left = percent(s.start_frame);
    blocks[i].style.width = percent(s.end_frame - s.start_frame);
    if (i) {
      handles[i-1].style.left = percent(s.start_frame);
      handles[i-1].title = '边界 ' + seconds(s.start_frame) + ' 秒，可拖动';
    }
    const stamp = $('segment-list').children[i]?.querySelector('.time-btn');
    if (stamp) stamp.textContent = seconds(s.start_frame) + '–' + seconds(s.end_frame) + ' s';
  });
}
function frameAt(event, element) {
  const rect = element.getBoundingClientRect();
  return Math.round((event.clientX - rect.left) / rect.width * info.frame_count);
}
function wireTimelineScrub() {
  const timeline = $('timeline-content');
  let pointerId = null;
  const move = event => {
    const target = Math.max(0, Math.min(info.frame_count - 1, frameAt(event, timeline)));
    master().loopSegment = segments.find(segment => segment.start_frame <= target && target < segment.end_frame);
    seek(target);
  };
  timeline.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointerId !== null || loading || saving || drag ||
        !master()?.readyState || event.target.closest('.boundary')) return;
    pointerId = event.pointerId;
    timeline.setPointerCapture(pointerId);
    event.preventDefault();
    move(event);
  });
  timeline.addEventListener('pointermove', event => {
    if (event.pointerId === pointerId) move(event);
  });
  timeline.addEventListener('pointerup', event => {
    if (event.pointerId !== pointerId) return;
    move(event);
    pointerId = null;
  });
  const stop = event => {
    if (event.pointerId === undefined || event.pointerId === pointerId) pointerId = null;
  };
  timeline.addEventListener('pointercancel', stop);
  timeline.addEventListener('lostpointercapture', stop);
  window.addEventListener('blur', stop);
}
function renderTimeline() {
  const track = $('segments-track');
  track.replaceChildren();
  for (const [i] of segments.entries()) {
    const block = document.createElement('button');
    block.className = 'block';
    block.dataset.segment = i;
    block.style.setProperty('--color',colors[i % colors.length]);
    block.textContent = i + 1;
    // Pointer gestures seek to their exact position; keyboard activation keeps segment jumping.
    block.onclick = event => { if (event.detail === 0) selectSegment(i); };
    track.append(block);
  }
  for (let i=1; i<segments.length; i++) {
    const handle = document.createElement('button');
    handle.className = 'boundary';
    handle.setAttribute('aria-label', '拖动第 ' + i + ' 个边界');
    handle.onpointerdown = event => {
      if (event.button !== 0 || loading || saving || drag) return;
      videos.forEach(video => video.pause());
      handle.setPointerCapture(event.pointerId);
      drag = {previous:snapshot(), start:segments[i].start_frame, pointerId:event.pointerId};
      event.preventDefault();
    };
    handle.onpointermove = event => {
      if (drag?.pointerId !== event.pointerId || !handle.hasPointerCapture(event.pointerId)) return;
      segments = moveBoundary(segments, i, frameAt(event,track));
      positionBlocks();
      seek(segments[i].start_frame);
    };
    handle.onpointerup = event => {
      if (drag?.pointerId !== event.pointerId) return;
      const {previous,start} = drag;
      drag = null;
      if (segments[i].start_frame !== start) {
        past.push(previous);
        future = [];
        persist();
      }
      render();
    };
    const cancelDrag = event => {
      if (drag?.pointerId !== event.pointerId) return;
      ({segments,source} = drag.previous);
      drag = null;
      render();
    };
    handle.onpointercancel = cancelDrag;
    handle.onlostpointercapture = cancelDrag;
    handle.onkeydown = event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      event.stopPropagation();
      if (loading || saving || drag) return;
      change(moveBoundary(segments,i,segments[i].start_frame + (event.key === 'ArrowLeft' ? -1 : 1)));
      $('segments-track').querySelectorAll('.boundary')[i-1]?.focus();
      seek(segments[i].start_frame);
    };
    track.append(handle);
  }
  positionBlocks();
}
function renderCards() {
  $('segment-list').replaceChildren();
  segments.forEach((segment,i) => {
    const card = document.createElement('article');
    card.className = 'segment-card';
    card.classList.toggle('selected',selectedSegments.has(i));
    card.dataset.segment = i;
    card.onclick = () => selectSegment(i);
    card.style.setProperty('--color',colors[i % colors.length]);
    const head = document.createElement('div');
    head.className = 'card-head';
    const number = document.createElement('b');
    number.textContent = String(i+1).padStart(2,'0');
    const timestamp = document.createElement('button');
    timestamp.className = 'time-btn';
    const selection = document.createElement('input');
    selection.type = 'checkbox';
    selection.className = 'segment-selection';
    selection.checked = selectedSegments.has(i);
    selection.setAttribute('aria-label','选择第 ' + (i+1) + ' 段');
    selection.title = '按住 Shift 点击另一段，可连续勾选或取消选择';
    selection.onclick = event => {
      event.stopPropagation();
      const start = event.shiftKey && selectionAnchor !== null ? Math.min(selectionAnchor,i) : i;
      const end = event.shiftKey && selectionAnchor !== null ? Math.max(selectionAnchor,i) : i;
      for (let index=start;index<=end;index++) {
        if (selection.checked) selectedSegments.add(index);
        else selectedSegments.delete(index);
      }
      selectionAnchor = i;
      syncSelectionCards();
      updateBatchSelection();
    };
    head.append(selection,number,timestamp);
    const resultButton = document.createElement('button');
    resultButton.type = 'button';
    resultButton.className = 'segment-result';
    resultButton.setAttribute('aria-label', '第 ' + (i+1) + ' 段标记失败');
    const syncResult = () => {
      const failed = segments[i].type === 'fail';
      resultButton.textContent = failed ? '失败' : '成功';
      resultButton.setAttribute('aria-pressed', String(failed));
      resultButton.title = failed ? '点击标为成功' : '点击标为失败';
    };
    resultButton.onclick = event => {
      event.stopPropagation();
      if (loading || saving || drag) return;
      past.push(snapshot());
      future = [];
      segments[i] = {...segments[i], type: segments[i].type === 'fail' ? 'success' : 'fail'};
      syncResult();
      persist();
      updateButtons();
    };
    syncResult();
    head.append(resultButton);
    if (kind === 'subtask') {
      for (const [mode, label, title] of [
        ['simplify','精简整理','把当前 caption 整理为简洁的 subtask，预览后采用'],
        ['diversify','多样化改写','调整句式与同义词，保留任务事实，预览后采用'],
      ]) {
        const button = document.createElement('button');
        button.className = 'caption-assist-button';
        button.textContent = label;
        button.title = title;
        button.onclick = event => {
          event.stopPropagation();
          openCaptionAssist(i,mode);
          generateCaptionAssist();
        };
        head.append(button);
      }
    }
    if (i) {
      const merge = document.createElement('button');
      merge.textContent = '与上一段合并';
      merge.onclick = event => {
        event.stopPropagation();
        change(mergeAt(segments,i));
      };
      head.append(merge);
    }
    card.append(head);
    let captionSelect = null;
    const field = (el,key) => {
      el.value = segment[key] || '';
      el.onfocus = () => {
        const previous = snapshot();
        el.oninput = () => {
          if (el.value === segments[i][key]) return;
          if (!el.edited) {
            past.push(previous);
            future = [];
            el.edited = true;
          }
          segments[i] = {...segments[i],[key]:el.value};
          if (key === 'caption' && captionSelect) syncCaptionChoice(captionSelect, el.value);
          persist();
          updatePlayback(frame(),true);
          updateButtons();
        };
      };
      el.onblur = () => { el.edited = false; if (key === 'category') updateCategories(); };
      return el;
    };
    if (kind === 'subtask' && captionVocabulary) {
      captionSelect = document.createElement('select');
      captionSelect.className = 'caption-choice';
      captionSelect.setAttribute('aria-label', '第 ' + (i+1) + ' 段标准 caption');
      captionSelect.append(new Option('', ''), ...captionVocabulary.items.map((item,index) =>
        new Option((index+1) + '. ' + (item.label_zh ? item.label_zh + ' · ' : '') + item.caption, item.id)));
      syncCaptionChoice(captionSelect, segment.caption);
      captionSelect.onclick = event => event.stopPropagation();
      captionSelect.onchange = () => {
        if (loading || saving || drag) return;
        const item = captionVocabulary.items.find(item => item.id === captionSelect.value);
        if (item && item.caption !== segments[i].caption) {
          past.push(snapshot());
          future = [];
          segments[i] = {...segments[i], caption:item.caption};
          caption.value = item.caption;
          syncCaptionChoice(captionSelect, item.caption);
          persist();
          updatePlayback(frame(),true);
          updateButtons();
        } else syncCaptionChoice(captionSelect, segments[i].caption);
      };
      card.append(captionSelect);
    }
    const caption = document.createElement('textarea');
    caption.placeholder = '填写这段的动作描述…';
    caption.setAttribute('aria-label','第 ' + (i+1) + ' 段 caption');
    card.append(field(caption,'caption'));
    if (kind === 'fine_action') {
      const category = document.createElement('input');
      category.className = 'category';
      category.placeholder = '选择或输入动作类别';
      category.setAttribute('list','categories');
      card.append(field(category,'category'));
    }
    $('segment-list').append(card);
  });
}
function updateCategories() {
  const values = [...new Set(segments.map(s => s.category).filter(Boolean))];
  $('categories').replaceChildren(...values.map(value => {
    const option = document.createElement('option');
    option.value = value;
    return option;
  }));
}
function updateButtons() {
  updateVocabularyControls();
  for (const field of $('segment-list').querySelectorAll('textarea,input,select,button')) field.disabled = loading || saving;
  $('undo').disabled = !past.length || loading || saving;
  $('redo').disabled = !future.length || loading || saving;
  for (const id of ['submit','mark','blank','import','export','kind','author','source']) $(id).disabled = loading || saving;
  $('open-appliance').hidden = kind !== 'subtask';
  $('open-appliance').disabled = loading || saving;
  updateNavigationButtons();
  updateBatchSelection();
}
function updateBatchSelection() {
  const selected = [...selectedSegments].sort((a,b) => a-b);
  const continuous = selected.length > 1 && selected.every((index,i) => !i || index === selected[i-1]+1);
  $('batch-selection-status').textContent = '已选 ' + selected.length + ' 段' +
    (selected.length > 1 && !continuous ? ' · 请选择连续分段' : '');
  $('merge-selected').disabled = loading || saving || !!drag || !continuous;
  $('clear-selection').disabled = loading || saving || !selected.length;
  $('select-all-segments').disabled = loading || saving || !!drag || !segments.length || selected.length === segments.length;
}
function syncSelectionCards() {
  for (const [index,card] of [...$('segment-list').children].entries()) {
    card.classList.toggle('selected',selectedSegments.has(index));
    const checkbox = card.querySelector('.segment-selection');
    if (checkbox) checkbox.checked = selectedSegments.has(index);
  }
}
function clearSegmentSelection() {
  selectedSegments.clear();
  selectionAnchor = null;
  syncSelectionCards();
  updateBatchSelection();
}
function selectAllSegments() {
  if (loading || saving || drag) return;
  selectedSegments = new Set(segments.map((_,index) => index));
  selectionAnchor = null;
  syncSelectionCards();
  updateBatchSelection();
}
function mergeSelectedSegments() {
  if (loading || saving || drag) return;
  const next = mergeSelected(segments,[...selectedSegments]);
  if (next === segments) { warn('请至少选择两个连续分段后合并。'); return; }
  warn();
  change(next);
  status('已合并选中分段 · 可撤销，请检查 caption');
}
function render() {
  renderCards();
  renderTimeline();
  updateCategories();
  updatePlayback(frame(),true);
  updateButtons();
}
function ruler() {
  $('timeline-content').style.width = zoom * 100 + '%';
  $('zoom-label').textContent = zoom + '×';
  const ticks = [];
  for (let i=0;i<=5*zoom;i++) {
    const label = document.createElement('span');
    label.className = 'tick';
    label.style.left = i/(5*zoom)*100 + '%';
    label.textContent = (duration()*i/(5*zoom)).toFixed(1) + ' s';
    ticks.push(label);
  }
  $('ruler').replaceChildren(...ticks);
}
function sourceChoices() {
  const records = submitted.filter(r => r.annotation_type === kind);
  humanAnnotationCount = new Set(records.map(r => r.annotator)).size;
  $('human-annotation-count').textContent = '人工标注：' + humanAnnotationCount + ' 份';
  $('human-annotation-count').title = '当前标注类型下已提交的人工标注人数；预标注与本地草稿不计入。每 3 秒自动同步。';
  $('annotation-stats').textContent = kind + ' · ' + humanAnnotationCount + ' 份已提交';
  const select = $('source');
  const options = [...(kind === 'subtask' && preset.result.segments.length ? [new Option('FLORA 预标注','flora')] : []),
    ...(kind === 'subtask' && modelPreset ? [new Option(modelPreset.source_annotation + ' 推理结果',modelChoice())] : []),
    ...records.map(r => new Option(r.annotator + ' 的标注', 'person:' + r.annotator)),
    new Option('从零标注','blank')];
  if (!options.some(option => option.value === selectedSource)) {
    options.push(new Option((source || '当前来源') + '（本地草稿）', selectedSource));
  }
  if (select.options.length !== options.length || options.some((option,i) =>
      option.value !== select.options[i].value || option.text !== select.options[i].text)) {
    select.replaceChildren(...options);
  }
  if (select.value !== selectedSource) select.value = selectedSource;
}
function renderEpisodeChoices() {
  if (!info.episodes) return;
  const select = $('dataset');
  // Native popup scrolling can reset when option text changes, even to the same value.
  if (document.activeElement === select) return;
  const episodes = new Map(info.episodes.map(episode => [String(episode.episode_index),episode]));
  for (const option of select.options) {
    const episode = episodes.get(option.value);
    if (!episode) continue;
    const status = episodeStatusKind === kind ? episodeStatuses.get(episode.episode_index) : null;
    const label = status
      ? (status.needs_review ? '⚠ 异常 · ' : '') +
        (status.human_count ? '已人工标注 ' + status.human_count + ' 份' : '未人工标注')
      : (episodeStatusFailed ? '状态暂不可用' : '状态读取中');
    const text = 'Episode ' + String(episode.episode_index).padStart(3,'0') + ' · ' +
      (episode.frame_count / info.fps).toFixed(1) + ' s · ' + label;
    if (option.text !== text) option.text = text;
  }
  const title = episodeStatusFailed ? '状态同步失败，已保留上次信息，稍后自动重试。' :
    '人工标注数按当前类型统计；异常标记属于整条 episode。每 3 秒同步。';
  if (select.title !== title) select.title = title;
}
function wireEpisodeSelector() {
  $('dataset').onchange = event => switchEpisode(event.target.value);
  $('dataset').onblur = renderEpisodeChoices;
}
async function refreshEpisodeStatuses() {
  if (!info.episodes) return false;
  const request = ++episodeStatusRead, requestedKind = kind;
  try {
    const data = await api('episode-status?' + new URLSearchParams({kind:requestedKind}));
    if (request !== episodeStatusRead || kind !== requestedKind) return false;
    if (data.annotation_type !== requestedKind || !Array.isArray(data.episodes) || data.episodes.some(row =>
      !Number.isInteger(row.episode_index) || !Number.isInteger(row.human_count) || row.human_count < 0 ||
      typeof row.needs_review !== 'boolean')) throw Error('episode 状态格式无效');
    episodeStatuses = new Map(data.episodes.map(row => [row.episode_index,row]));
    episodeStatusKind = requestedKind;
    episodeStatusFailed = false;
    renderEpisodeChoices();
    return true;
  } catch {
    if (request === episodeStatusRead && kind === requestedKind) {
      episodeStatusFailed = true;
      renderEpisodeChoices();
    }
    return false;
  }
}
async function refreshAnnotations() {
  const request = ++annotationRead;
  try {
    const records = await api('annotations');
    if (request !== annotationRead) return false;
    if (!Array.isArray(records)) throw Error('标注列表格式无效');
    submitted = records;
    sourceChoices();
    return true;
  } catch {
    if (request === annotationRead) {
      $('human-annotation-count').textContent = '人工标注：' + humanAnnotationCount + ' 份 · 同步失败';
      $('human-annotation-count').title = '显示上次同步的数量，连接恢复后自动重试；正在编辑的内容保留。';
    }
    return false;
  }
}
function reviewMessage(message, success = false) {
  $('review-feedback').textContent = message;
  $('review-feedback').className = success ? 'review-feedback success' : 'review-feedback';
}
function renderReviewFlags() {
  $('review-status').hidden = !reviewFlags.length;
  $('review-status-button').textContent = '异常 · 待人工复审（' + reviewFlags.length + ' 条备注） · 点击查看';
  const list = $('review-flags');
  list.replaceChildren();
  if (!reviewFlags.length) { list.textContent = '尚无异常备注。'; return; }
  for (const flag of reviewFlags) {
    const row = document.createElement('article');
    row.className = 'review-flag';
    const meta = document.createElement('div');
    meta.className = 'review-flag-meta';
    meta.textContent = flag.annotator + ' · ' + (flag.annotation_type === 'fine_action' ? '细粒度动作' : 'Subtask') +
      ' · ' + new Date(flag.created_at * 1000).toLocaleString();
    const note = document.createElement('p');
    note.textContent = flag.note;
    row.append(meta, note);
    list.append(row);
  }
}
async function refreshReviewFlags() {
  const request = ++reviewRead;
  try {
    const data = await api('review-flags');
    if (request !== reviewRead) return false;
    if (!Array.isArray(data.flags)) throw Error('复审记录格式无效');
    reviewFlags = data.flags;
    renderReviewFlags();
    return true;
  } catch {
    if (request === reviewRead) {
      $('review-status').hidden = false;
      $('review-status-button').textContent = reviewFlags.length
        ? '异常 · 待人工复审（' + reviewFlags.length + ' 条备注，更新失败） · 点击重试'
        : '人工复审状态同步失败 · 点击重试';
    }
    return false;
  }
}
function openReview() {
  const dialog = $('review-dialog');
  if (dialog.open) return;
  $('review-author').value = $('author').value.trim();
  $('review-context').textContent = 'Episode ' + info.episode_index + ' · ' +
    (kind === 'fine_action' ? '细粒度动作' : 'Subtask');
  reviewMessage('');
  videos.forEach(video => video.pause());
  dialog.showModal();
  refreshReviewFlags();
}
async function submitReview() {
  if (reviewSaving) return;
  const reviewer = $('review-author').value.trim();
  const note = $('review-note').value.trim();
  if (!reviewer || reviewer.length > 80) {
    reviewMessage('请填写标注人署名（最多 80 字）。'); $('review-author').focus(); return;
  }
  if (!note || note.length > 2000) {
    reviewMessage('请填写异常备注（最多 2000 字）。'); $('review-note').focus(); return;
  }
  reviewSaving = true;
  $('submit-review').disabled = true;
  $('close-review').disabled = true;
  reviewMessage('正在提交…', true);
  try {
    const flag = await api('review-flags', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({episode_index:info.episode_index, annotator:reviewer, annotation_type:kind, note})});
    ++reviewRead;
    reviewFlags = [flag, ...reviewFlags.filter(item => item.report_id !== flag.report_id)];
    renderReviewFlags();
    author = reviewer;
    $('author').value = reviewer;
    try { localStorage.setItem('annotation-editor-author', reviewer); } catch {}
    $('review-note').value = '';
    reviewMessage('已标记异常，等待人工复审。', true);
    await Promise.all([refreshReviewFlags(),refreshEpisodeStatuses()]);
  } catch (error) {
    reviewMessage('提交失败，备注已保留：' + error.message);
  } finally {
    reviewSaving = false;
    $('submit-review').disabled = false;
    $('close-review').disabled = false;
  }
}
function startAnnotationSync() {
  const refresh = () => Promise.all([refreshAnnotations(), refreshReviewFlags(),refreshEpisodeStatuses()]);
  setInterval(() => { if (!document.hidden) return refresh(); }, 3000);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}
function updateAuthor() {
  author = $('author').value.trim();
  localStorage.setItem('annotation-editor-author', author);
}
async function context() {
  if (segments.length && !persist()) {
    $('kind').value = kind;
    warn('当前草稿保存失败，请导出后再切换类型。');
    return;
  }
  selectedSegments.clear();
  selectionAnchor = null;
  kind = $('kind').value;
  renderEpisodeChoices();
  warn();
  let selection = kind === 'subtask' && preset.result.segments.length ? 'flora'
    : kind === 'subtask' && modelPreset ? modelChoice() : 'blank';
  try {
    const preferred = localStorage.getItem(sourcePreferenceKey());
    const old = previousDraft();
    selection = preferred || (old ? sourceChoice(old.draft.source) : selection);
  } catch (error) {
    warn('读取本地草稿时遇到问题：' + error.message);
  }
  segments = [];
  applianceEvents = [];
  source = null;
  selectedSource = 'blank';
  past = [];
  future = [];
  sourceChoices();
  await importSource({selection, restoreDraft:true, remember:false, resetHistory:true});
}
function askOverwrite() {
  const dialog = $('overwrite-dialog');
  $('overwrite-message').textContent = 'Episode ' + info.episode_index + ' 已有「' + author +
    '」的' + (kind === 'subtask' ? '子任务' : '细粒度动作') + '标注。要用当前标注覆盖吗？';
  return new Promise(resolve => {
    dialog.returnValue = 'cancel';
    dialog.addEventListener('close', () => resolve(dialog.returnValue), {once:true});
    dialog.showModal();
  });
}
function payload() {
  const result = {segments:segments.map(({appliance_state, ...segment}) => ({
    ...segment,
    type:segment.type ?? 'success',
    ...(applianceEvents.length ? {appliance_state:applianceStateAt(applianceEvents,segment.start_frame)} : {}),
  }))};
  if (applianceEvents.length) result.appliance_events = applianceEvents;
  return {dataset_name:info.dataset_name, ...(info.dataset_id ? {dataset_id:info.dataset_id} : {}), episode_index:info.episode_index, fps:info.fps,
    frame_count:info.frame_count, annotation_type:kind, annotator:author,
    source_annotation:source, result};
}
async function submit() {
  if (saving || loading || drag) return;
  updateAuthor();
  if (!author) { warn('请先填写标注人姓名'); $('author').focus(); return; }
  if (segments.some(s => !s.caption.trim() || (kind === 'fine_action' && !s.category.trim()))) {
    warn('请补齐每段 caption 和所需的动作类别。');
    return;
  }
  saving = true;
  updateButtons();
  warn();
  try {
    const body = payload();
    for (;;) {
      try {
        await api('annotation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        break;
      } catch (error) {
        if (error.status !== 409 || typeof error.detail?.created_at !== 'number') throw error;
        persist();
        const decision = await askOverwrite();
        if (decision !== 'yes') {
          if (decision === 'no') status('已保留原提交和当前草稿');
          return;
        }
        body.expected_created_at = error.detail.created_at;
      }
    }
    localStorage.removeItem(draftKey());
    status('已提交');
    await Promise.all([refreshAnnotations(),refreshEpisodeStatuses()]);
    collectionControls?.refresh().catch(error=>warn(error.message));
  } catch(error) { warn(error.message); }
  finally { saving = false; updateButtons(); }
}
async function importSource({selection = $('source').value, restoreDraft = false, remember = true, resetHistory = false} = {}) {
  if (!selection || loading || saving || drag) return;
  if (segments.length && !persist()) {
    sourceChoices();
    warn('当前草稿保存失败，请导出后再加载其他来源。');
    return;
  }
  loading = true;
  updateButtons();
  try {
    const alternatives = submitted.filter(row => row.annotation_type === kind).map(row => 'person:' + row.annotator);
    if (kind === 'subtask') alternatives.push('flora', modelChoice());
    const candidates = selection === 'blank' ? ['blank'] : [...new Set([selection, ...alternatives])];
    let draft = null, record = null, actualSelection = selection;
    for (const candidate of candidates) {
      draft = restoreDraft ? sourceDraft(candidate) : null;
      record = draft ? {result:{segments:draft.segments, appliance_events:draft.applianceEvents}, source_annotation:draft.source} : null;
      if (!record) {
        if (candidate === 'blank') record = {result:{segments:blank()}, source_annotation:null};
        else if (candidate === 'flora') record = kind === 'subtask' ? preset : null;
        else if (candidate.startsWith('model:tempseg-sft-')) record = kind === 'subtask' && candidate === modelChoice() ? modelPreset : null;
        else if (candidate.startsWith('person:')) record = await api('annotation?' + new URLSearchParams({author:candidate.slice(7),kind}));
        else throw Error('标注来源无效');
      }
      if (record?.result?.segments?.length) {
        actualSelection = candidate;
        break;
      }
      record = null;
    }
    if (remember) localStorage.setItem(sourcePreferenceKey(), selection);
    const missing = !record;
    const next = record ? structuredClone(record.result.segments) : blank();
    const nextEvents = structuredClone(record?.result?.appliance_events || []);
    let nextSource = record?.source_annotation || null;
    if (record && actualSelection.startsWith('person:')) nextSource = actualSelection.slice(7);
    if (resetHistory) {
      segments = next;
      applianceEvents = nextEvents;
      source = nextSource;
      selectedSource = sourceChoice(source);
      sourceChoices();
      render();
    } else change(next, nextSource, snapshot(), nextEvents);
    sourceChoices();
    status(draft ? '已恢复本地草稿' : '已加载所选来源');
    let message = record?.warning || '';
    if (actualSelection === modelChoice() && modelPreset) message = modelPreset.warning;
    if (record && actualSelection !== selection) message = '所选来源暂无标注，已加载下拉框所示来源。' + message;
    if (missing) message = '当前类型暂无可用标注，已打开空白标注。';
    if (modelSourceWarning && actualSelection === modelChoice()) message = modelSourceWarning;
    warn(message);
  } catch(error) {
    if (!segments.length) {
      segments = blank();
      applianceEvents = [];
      source = null;
      selectedSource = 'blank';
      render();
    }
    sourceChoices();
    warn('加载标注来源失败：' + error.message);
  } finally { loading = false; updateButtons(); }
}
function renderApplianceDialog() {
  $('appliance-frame').textContent = '第 ' + applianceFrame + ' 帧 · ' + seconds(applianceFrame) + ' 秒';
  const current = applianceStateAt(applianceEvents,applianceFrame);
  const picker = $('appliance-options');
  picker.replaceChildren();
  for (const [signal, {label, options}] of Object.entries(applianceSignals)) {
    const [device, field] = signal.split('_');
    const group = document.createElement('fieldset');
    const description = document.createElement('legend');
    description.textContent = label + ' · 当前' + options[current[device][field]];
    group.append(description);
    for (const [value, text] of Object.entries(options)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.onclick = () => setApplianceSignal(signal,value);
      group.append(button);
    }
    picker.append(group);
  }
  const list = $('appliance-events');
  list.replaceChildren();
  if (!applianceEvents.length) list.textContent = '暂无设备状态点';
  for (const event of applianceEvents) {
    const row = document.createElement('li');
    const {label, options} = applianceSignals[event.signal];
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.textContent = '第 ' + event.frame_index + ' 帧 · ' + label + ' ' + options[event.value];
    jump.onclick = () => {
      applianceFrame = event.frame_index;
      seek(applianceFrame);
      renderApplianceDialog();
    };
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '删除';
    remove.title = '删除此状态点 · 可撤销';
    remove.onclick = () => removeApplianceSignal(event);
    row.append(jump,remove);
    list.append(row);
  }
}
function openApplianceDialog() {
  if (kind !== 'subtask' || loading || saving || drag || !master()?.readyState) return;
  videos.forEach(video => video.pause());
  applianceFrame = frame();
  renderApplianceDialog();
  $('appliance-dialog').showModal();
}
function editApplianceEvents(next) {
  past.push(snapshot());
  future = [];
  applianceEvents = next;
  updateButtons();
  return persist();
}
function setApplianceSignal(signal, value) {
  if (loading || saving || !$('appliance-dialog').open) return;
  const event = {frame_index:applianceFrame,signal,value};
  const stored = editApplianceEvents(upsertApplianceEvent(applianceEvents,event));
  $('appliance-dialog').close();
  if (stored) status('已在第 ' + applianceFrame + ' 帧记录设备状态');
}
function removeApplianceSignal(event) {
  if (loading || saving || !$('appliance-dialog').open) return;
  editApplianceEvents(applianceEvents.filter(row => row !== event));
  renderApplianceDialog();
}
function mark() {
  if (loading || saving) return;
  if (drag) {
    status('请先松开正在拖动的边界');
    return;
  }
  const video = master();
  if (!video || video.readyState < 1) {
    status('等待视频时间轴加载');
    return;
  }
  if (video.ended) {
    status('视频末尾已有边界');
    return;
  }
  const current = frame();
  const next = splitAt(segments,current);
  if (next === segments) status('此帧已有边界');
  else change(next);
}
function renderSignals() {
  $('signal-options').replaceChildren();
  $('signal-plots').replaceChildren();
  if (!signals?.names.length) {
    $('signal-options').textContent = '这条样例没有可用信号。';
    return;
  }
  signals.names.forEach((name,index) => {
    const label = document.createElement('label');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = index === 0;
    const plot = document.createElement('div');
    plot.className = 'signal';
    const title = document.createElement('span');
    title.textContent = name;
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 100;
    canvas.onclick = event => seek(frameAt(event,canvas));
    label.append(toggle,document.createTextNode(name));
    plot.append(title,canvas);
    $('signal-options').append(label);
    $('signal-plots').append(plot);
    toggle.onchange = () => { plot.hidden = !toggle.checked; drawSignals(frame()); };
    plot.hidden = !toggle.checked;
  });
}
function openCaptionAssist(index, mode = 'simplify') {
  if (loading || saving || drag || kind !== 'subtask' || !segments[index]) return;
  const segment = segments[index];
  assistTarget = {index, episode:info.episode_index, kind, mode, segment:{...segment}};
  ++assistRequest;
  $('caption-assist-title').textContent = (mode === 'diversify' ? '多样化改写' : '精简整理') + ' · Subtask';
  $('caption-assist-description').textContent = mode === 'diversify'
    ? '仅发送当前 caption 文本，调整句式和可靠的同义词，保留动作、对象、颜色、左右手与成败信息。请对照视频复核，AI 改写可能改变原意。'
    : '仅将当前 caption 文本发给配置的文本模型。同一目标的动作阶段可归纳为完整操作；跨对象／目标内容保留并提示。请对照视频复核，AI 建议可能遗漏或改错事实。';
  $('caption-assist-generate').textContent = mode === 'diversify' ? '换一种表达' : '重新生成';
  $('caption-assist-original').textContent = segment.caption;
  $('caption-assist-result').value = '';
  $('caption-assist-warnings').textContent = '';
  $('caption-assist-feedback').textContent = '';
  $('caption-assist-apply').disabled = true;
  $('caption-assist-generate').disabled = false;
  videos.forEach(video => video.pause());
  $('caption-assist-dialog').showModal();
}
function closeCaptionAssist() {
  ++assistRequest;
  assistTarget = null;
  $('caption-assist-dialog').close();
}
async function generateCaptionAssist() {
  if (!assistTarget || $('caption-assist-generate').disabled) return;
  const request = ++assistRequest;
  const target = assistTarget;
  $('caption-assist-generate').disabled = true;
  $('caption-assist-apply').disabled = true;
  $('caption-assist-warnings').textContent = '';
  $('caption-assist-feedback').textContent = (target.mode === 'diversify' ? '正在改写' : '正在整理') + '…原文与时间边界保持不变。';
  try {
    const result = await api('caption-assist', {method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({annotation_type:target.kind,caption:target.segment.caption,mode:target.mode})});
    if (request !== assistRequest || assistTarget !== target) return;
    if (typeof result.caption !== 'string' || !result.caption.trim() || !Array.isArray(result.warnings)) {
      throw Error('返回的整理建议无效');
    }
    $('caption-assist-result').value = result.caption;
    $('caption-assist-warnings').textContent = result.warnings.join('\n');
    $('caption-assist-feedback').textContent = '请核对对象、成败与任务范围；可以修改建议后再采用。';
    $('caption-assist-apply').disabled = false;
  } catch (error) {
    if (request === assistRequest) $('caption-assist-feedback').textContent = '生成失败：' + error.message;
  } finally {
    if (request === assistRequest) $('caption-assist-generate').disabled = false;
  }
}
function applyCaptionAssist() {
  const target = assistTarget;
  if (!target || $('caption-assist-apply').disabled) return;
  const current = segments[target.index], expected = target.segment;
  if (target.episode !== info.episode_index || target.kind !== kind || !current ||
      current.start_frame !== expected.start_frame || current.end_frame !== expected.end_frame ||
      current.caption !== expected.caption) {
    $('caption-assist-feedback').textContent = '原分段已变化，请关闭并重新整理。';
    $('caption-assist-apply').disabled = true;
    return;
  }
  const text = $('caption-assist-result').value.trim();
  if (!text) { $('caption-assist-feedback').textContent = '建议不能为空。'; return; }
  if (text !== current.caption) {
    change(segments.map((segment,index) => index === target.index ? {...segment,caption:text} : segment));
  }
  closeCaptionAssist();
}
let lastSignalFrame = -1;
function drawSignals(at) {
  if (!signals || !$('signal-plots').closest('details').open) return;
  for (const [i,plot] of [...$('signal-plots').children].entries()) {
    if (plot.hidden) continue;
    const canvas = plot.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    const values = signals.values.map(row => row[i]);
    const finite = values.filter(Number.isFinite);
    const [min,max] = [Math.min(...finite), Math.max(...finite)];
    const width = canvas.width, height = canvas.height;
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle = '#0a1322';
    ctx.fillRect(0,0,width,height);
    ctx.strokeStyle = colors[i % colors.length];
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    values.forEach((v,j) => {
      if (!Number.isFinite(v)) { started = false; return; }
      const x = j/info.frame_count*width;
      const y = max === min ? height/2 : height-8-(v-min)/(max-min)*(height-16);
      if (started) ctx.lineTo(x,y);
      else ctx.moveTo(x,y);
      started = true;
    });
    ctx.stroke();
    ctx.fillStyle = '#29baf4';
    ctx.fillRect(at/info.frame_count*width,0,2,height);
  }
  lastSignalFrame = at;
}
function showHelp() {
  const dialog = $('help-dialog');
  if (dialog.open) return;
  videos.forEach(video => video.pause());
  dialog.showModal();
}
function wire() {
  $('vocabulary-import').onclick = () => $('vocabulary-file').click();
  $('vocabulary-file').onchange = event => importVocabularyFile(event.target.files[0]);
  $('vocabulary-reset').onclick = resetVocabulary;
  $('select-all-segments').onclick = selectAllSegments;
  $('merge-selected').onclick = mergeSelectedSegments;
  $('clear-selection').onclick = clearSegmentSelection;
  $('caption-assist-generate').onclick = generateCaptionAssist;
  $('caption-assist-apply').onclick = applyCaptionAssist;
  $('caption-assist-close').onclick = closeCaptionAssist;
  $('caption-assist-dialog').addEventListener('cancel', event => { event.preventDefault(); closeCaptionAssist(); });
  $('open-review').onclick = openReview;
  $('review-status-button').onclick = openReview;
  $('close-review').onclick = () => { if (!reviewSaving) $('review-dialog').close(); };
  $('submit-review').onclick = submitReview;
  $('review-dialog').addEventListener('cancel', event => { if (reviewSaving) event.preventDefault(); });
  $('open-help').onclick = showHelp;
  $('close-help').onclick = () => $('help-dialog').close();
  $('play').onclick = togglePlay;
  const player = $('player');
  const fullscreen = $('fullscreen');
  fullscreen.hidden = !document.fullscreenEnabled;
  fullscreen.onclick = async () => {
    try {
      if (document.fullscreenElement === player) await document.exitFullscreen();
      else await player.requestFullscreen();
    } catch {
      warn('当前浏览器无法切换全屏');
    }
  };
  document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement === player ? '退出全屏' : '全屏';
    fullscreen.setAttribute('aria-label', label);
    fullscreen.title = label;
  });
  $('frame-step').max = Math.max(1, info.frame_count - 1);
  $('frame-step').onchange = () => { $('frame-step').value = frameStep(); };
  wireFrameButton($('prev-frame'), -1);
  wireFrameButton($('next-frame'), 1);
  $('speed').onchange = event => {
    const playbackRate = Number(event.target.value);
    videos.forEach(video => setVideoPlaybackRate(video, playbackRate));
  };
  $('loop').onchange = () => { master().loopSegment = segments[active]; };
  $('mark').onclick = mark;
  $('open-appliance').onclick = openApplianceDialog;
  $('close-appliance').onclick = () => $('appliance-dialog').close();
  $('scrub').oninput = event => seek(Number(event.target.value));
  wireTimelineScrub();
  $('zoom-in').onclick = () => { zoom = Math.min(8,zoom*2); ruler(); };
  $('zoom-out').onclick = () => { zoom = Math.max(1,zoom/2); ruler(); };
  $('undo').onclick = () => restore(past,future);
  $('redo').onclick = () => restore(future,past);
  $('author').onchange = updateAuthor;
  $('author').onkeydown = event => { if (event.key === 'Enter') $('author').blur(); };
  $('kind').onchange = async () => { await context(); refreshAnnotations(); refreshEpisodeStatuses(); collectionControls?.refresh().catch(error=>warn(error.message)); };
  wireEpisodeSelector();
  $('previous-in-order').onclick = () => sequentialEpisode(-1);
  $('next-in-order').onclick = () => sequentialEpisode(1);
  $('previous-annotation').onclick = () => nextEpisode(-1);
  $('next-annotation').onclick = () => nextEpisode(1);
  updateNavigationButtons();
  $('submit').onclick = submit;
  $('source').onchange = () => importSource({restoreDraft:true});
  $('import').onclick = () => importSource();
  $('blank').onclick = () => importSource({selection:'blank'});
  $('signal-plots').closest('details').ontoggle = () => drawSignals(frame());
  $('export').onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload(),null,2)], {type:'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'episode_' + info.episode_index + '_' + kind + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
  };
  document.addEventListener('keydown', event => {
    if ($('help-dialog').open || $('overwrite-dialog').open || $('review-dialog').open || $('caption-assist-dialog').open || $('appliance-dialog').open) return;
    if (event.target.matches('textarea,input,select,[contenteditable]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      event.shiftKey ? restore(future,past) : restore(past,future);
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat && event.key.toLowerCase() === 'm') {
      event.preventDefault();
      mark();
    } else if (event.code === 'Space' && !event.target.closest('button')) {
      event.preventDefault();
      togglePlay();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      stepFrames(event.key === 'ArrowLeft' ? -1 : 1);
    }
  });
}
async function init() {
  const speed = $('speed');
  speed.value = speed.querySelector('option[selected]').value;
  [info,preset,submitted] = await Promise.all([api('info'),api('source'),api('annotations')]);
  try { migrateLegacyWorkspace(localStorage,info); } catch { warn('旧草稿迁移失败，请检查浏览器存储空间。'); }
  if (info.episodes) {
    try {
      const response = info.dataset_id
        ? {status:200,ok:true,json:()=>api('model-preset')}
        : await fetch('/editor-static/flora-sft-v1.json', {cache:'no-store'});
      if (response.status !== 404) {
        if (!response.ok) throw Error('读取模型结果失败');
        const data = await response.json();
        modelPreset = modelRecord(data);
      }
    } catch (error) {
      modelSourceWarning = 'TempSeg 结果加载失败：' + error.message;
    }
  }
  if (info.episodes) {
    $('episode-selector-label').textContent = 'Episode（共 ' + info.episodes.length + ' 条）';
    $('dataset').replaceChildren(...info.episodes.map(episode => new Option(
      'Episode ' + String(episode.episode_index).padStart(3,'0') + ' · ' +
      (episode.frame_count / info.fps).toFixed(1) + ' s', String(episode.episode_index))));
    $('dataset').value = String(info.episode_index);
  } else {
    $('dataset').value = location.port;
  }
  $('author').value = localStorage.getItem('annotation-editor-author') || '';
  const requestedKind = new URLSearchParams(location.search).get('kind');
  if (['subtask', 'fine_action'].includes(requestedKind)) $('kind').value = requestedKind;
  $('instruction').textContent = info.instruction || '—';
  $('episode-info').textContent = 'Episode ' + info.episode_index + ' · ' + info.frame_count + ' 帧 · ' + duration().toFixed(2) + ' s';
  $('scrub').max = info.frame_count - 1;
  await initializeVocabulary();
  mountVideos();
  ruler();
  wire();
  updateAuthor();
  await context();
  if (info.dataset_id) {
    try {
      collectionControls = await mountCollections({info,api,getKind:()=>kind,isBusy:()=>saving||loading||!!drag,
        beforeLeave:()=>{if(persist())return true;warn('草稿保存失败，请先导出 JSON。');return false;}});
    } catch (error) { warn('数据合集列表加载失败：'+error.message); }
  }
  refreshEpisodeStatuses();
  refreshReviewFlags();
  startAnnotationSync();
  requestAnimationFrame(tick);
  try {
    signals = await api('signals');
    renderSignals();
    drawSignals(frame());
  } catch {
    $('signal-options').textContent = '状态曲线暂不可用。';
  }
}
async function recoverDatasetLoad(error) {
  warn('当前数据集加载失败：' + error.message + '。可在上方切换其他数据集。');
  status('加载失败');
  for (const id of ['submit','mark','open-appliance','import','blank','kind','export']) $(id).disabled=true;
  try {
    await mountCollections({info:{dataset_id:pageDataset||'default'},api,getKind:()=>kind,
      isBusy:()=>false,beforeLeave:()=>true});
  } catch { $('collection-feedback').textContent='合集列表暂不可用，请刷新重试。'; }
}
init().catch(recoverDatasetLoad);
