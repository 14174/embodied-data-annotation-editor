"""Independent annotation files; source labels are never overwritten."""
import hashlib
import json
import os
import tempfile
import time
import uuid
from pathlib import Path
from threading import Lock

TYPES = {'subtask', 'fine_action'}
DOOR_STATES = ('open', 'closed', 'unknown')
CYCLE_STATES = ('idle', 'running', 'finished', 'unknown')
APPLIANCE_SIGNALS = {
    'washer_door': DOOR_STATES, 'dryer_door': DOOR_STATES,
    'washer_cycle': CYCLE_STATES, 'dryer_cycle': CYCLE_STATES,
}
WRITE_LOCK = Lock()


def validate_appliance_events(events, frame_count):
    if events is None:
        return []
    if not isinstance(events, list):
        raise ValueError('设备状态打点应为列表')
    result = {}
    for row in events:
        if not isinstance(row, dict):
            raise ValueError('设备状态打点格式无效')
        frame, signal, value = row.get('frame_index'), row.get('signal'), row.get('value')
        if type(frame) is not int or not 0 <= frame < frame_count:
            raise ValueError('设备状态打点超出视频帧范围')
        if not isinstance(signal, str) or value not in APPLIANCE_SIGNALS.get(signal, ()):
            raise ValueError('设备状态或信号不在闭集词表中')
        if (frame, signal) in result:
            raise ValueError('同一帧的同一设备信号只能有一条记录')
        result[frame, signal] = {'frame_index': frame, 'signal': signal, 'value': value}
    return [result[key] for key in sorted(result)]


def attach_appliance_states(segments, events):
    current = dict.fromkeys(APPLIANCE_SIGNALS, 'unknown')
    index = 0
    for segment in segments:
        frame = segment['start_frame']
        while index < len(events) and events[index]['frame_index'] <= frame:
            event = events[index]
            current[event['signal']] = event['value']
            index += 1
        segment['appliance_state'] = {
            'source': 'video_annotation', 'frame_index': frame,
            'washer': {'door': current['washer_door'], 'cycle': current['washer_cycle']},
            'dryer': {'door': current['dryer_door'], 'cycle': current['dryer_cycle']},
        }


def episode_statuses(root, indexes, kind):
    """Read lightweight per-episode status without loading caption contents."""
    if kind not in TYPES:
        raise ValueError('标注类型无效')
    result = []
    for index in sorted(indexes):
        directory = root / f'episode_{index:06d}'
        count = sum(path.is_file() for path in (directory / kind).glob('*.json'))
        flagged = any(path.is_file() for path in (directory / 'review_flags').glob('*.json'))
        result.append({'episode_index': index, 'human_count': count, 'needs_review': flagged})
    return result


def next_episode(root, indexes, current, kind, direction=1):
    """Find an unannotated episode in the requested direction, wrapping once."""
    if kind not in TYPES:
        raise ValueError('标注类型无效')
    if direction not in (-1, 1):
        raise ValueError('跳转方向无效')
    indexes = sorted(indexes, reverse=direction < 0)
    ordered = ([i for i in indexes if (i - current) * direction > 0] +
               [i for i in indexes if (i - current) * direction < 0])
    for index in ordered:
        directory = root / f'episode_{index:06d}' / kind
        if not any(path.is_file() for path in directory.glob('*.json')):
            return {'episode_index': index, 'unannotated': True}
    return {'episode_index': ordered[0] if ordered else None, 'unannotated': False}


class AnnotationConflict(Exception):
    def __init__(self, created_at):
        self.created_at = created_at

class AnnotationStore:
    def __init__(self, root: Path, frame_count: int):
        self.root, self.frame_count = root, frame_count

    def _path(self, author, kind):
        if not isinstance(author, str) or not author.strip() or len(author.strip()) > 80:
            raise ValueError('请填写标注人姓名（最多 80 字）')
        if kind not in TYPES:
            raise ValueError('标注类型无效')
        key = hashlib.sha256(author.strip().encode()).hexdigest()
        return self.root / kind / (key + '.json')

    def validate(self, segments):
        if not isinstance(segments, list) or not segments:
            raise ValueError('至少需要一个分段')
        end = 0
        for s in segments:
            if not isinstance(s, dict):
                raise ValueError('分段格式错误')
            a, b = s.get('start_frame'), s.get('end_frame')
            if type(a) is not int or type(b) is not int or a != end or not a < b <= self.frame_count:
                raise ValueError('分段须为连续整数帧区间，不能有空隙、重叠或零长度段')
            if not isinstance(s.get('caption'), str) or not s['caption'].strip():
                raise ValueError('请补齐每段 caption 后提交')
            if not isinstance(s.get('category', ''), str):
                raise ValueError('动作类别应为文本')
            if s.get('type', 'success') not in ('success', 'fail'):
                raise ValueError('分段结果只能是 success 或 fail')
            end = b
        if end != self.frame_count:
            raise ValueError('最后一段须覆盖到视频末尾')

    def save(self, author, kind, segments, source=None, metadata=None, *,
             protect_existing=False, expected_created_at=None, appliance_events=None):
        path = self._path(author, kind)
        self.validate(segments)
        events = validate_appliance_events(appliance_events, self.frame_count)
        result = {'segments': [
            {**{k: s.get(k, '') for k in ('start_frame', 'end_frame', 'caption', 'category')},
             'type': s.get('type', 'success')}
            for s in segments
        ]}
        if events:
            result['appliance_events'] = events
            attach_appliance_states(result['segments'], events)
        with WRITE_LOCK:
            if protect_existing and path.exists():
                existing = json.loads(path.read_text())
                if existing['created_at'] != expected_created_at:
                    raise AnnotationConflict(existing['created_at'])
            data = dict(metadata or {})
            data.update(annotation_type=kind, annotator=author.strip(), created_at=time.time(),
                        frame_count=self.frame_count, source_annotation=source,
                        result=result)
            self._write(path, data)
        return data

    def _write(self, path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(mode='w',encoding='utf8',dir=path.parent,delete=False) as f:
                tmp=f.name
                json.dump(data,f,ensure_ascii=False,indent=2)
                f.flush(); os.fsync(f.fileno())
            os.replace(tmp,path)
        finally:
            if tmp and os.path.exists(tmp): os.unlink(tmp)

    def get(self, author, kind):
        path = self._path(author,kind)
        return json.loads(path.read_text()) if path.exists() else None

    def list(self):
        return [json.loads(p.read_text()) for kind in sorted(TYPES)
                for p in sorted((self.root / kind).glob('*.json'))]

    def flag(self, author, kind, note, metadata=None):
        self._path(author, kind)  # Apply the same signature and type validation.
        if not isinstance(note, str) or not note.strip() or len(note.strip()) > 2000:
            raise ValueError('请填写异常备注（最多 2000 字）')
        data = dict(metadata or {})
        data.update(report_id=uuid.uuid4().hex, status='needs_review', annotator=author.strip(),
                    annotation_type=kind, note=note.strip(), frame_count=self.frame_count,
                    created_at=time.time())
        self._write(self.root / 'review_flags' / (data['report_id'] + '.json'), data)
        return data

    def flags(self):
        records = [json.loads(p.read_text()) for p in (self.root / 'review_flags').glob('*.json')]
        return sorted(records, key=lambda record: record['created_at'], reverse=True)
