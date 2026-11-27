const doors = {open:'打开', closed:'关闭', unknown:'未知'};
const cycles = {idle:'未启动', running:'进行中', finished:'完成', unknown:'未知'};

export const applianceSignals = {
  washer_door: {label:'洗衣机门', options:doors},
  dryer_door: {label:'烘干机门', options:doors},
  washer_cycle: {label:'洗衣进度', options:cycles},
  dryer_cycle: {label:'烘干进度', options:cycles},
};

export function applianceStateAt(events, frame) {
  const state = {
    source:'video_annotation', frame_index:frame,
    washer:{door:'unknown', cycle:'unknown'},
    dryer:{door:'unknown', cycle:'unknown'},
  };
  for (const event of events) {
    if (event.frame_index > frame) break;
    const [device, field] = event.signal.split('_');
    state[device][field] = event.value;
  }
  return state;
}

export function upsertApplianceEvent(events, event) {
  const remaining = events.filter(row => row.frame_index !== event.frame_index || row.signal !== event.signal);
  return [...remaining, event].sort((a,b) => a.frame_index - b.frame_index || a.signal.localeCompare(b.signal));
}
